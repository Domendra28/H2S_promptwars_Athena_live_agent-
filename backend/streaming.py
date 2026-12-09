"""Bidirectional streaming session manager, validation, and ADK event bridge."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import os
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from google.adk.agents import LiveRequestQueue
from google.adk.agents.run_config import RunConfig, StreamingMode
from google.adk.events.event import Event
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.adk.utils import model_name_utils as _adk_model_name_utils
from google.genai import types

from backend.agent import root_agent

logger = logging.getLogger(__name__)

_orig_is_gemini_3_x_live = _adk_model_name_utils._is_gemini_3_x_live


def _is_modern_gemini_live(model_string: str | None) -> bool:
    """Enable audio=/video= send_realtime_input routing for Gemini 4.x+ Live models."""
    if _orig_is_gemini_3_x_live(model_string):
        return True
    if not model_string:
        return False
    model_name = _adk_model_name_utils.extract_model_name(model_string)
    return model_name.startswith("gemini-4") and "-live" in model_name


_adk_model_name_utils._is_gemini_3_x_live = _is_modern_gemini_live

APP_NAME = "athena_vision_live"
MAX_IMAGE_BYTES = 1_048_576  # 1 MiB
JPEG_MAGIC_HEADER = b"\xff\xd8\xff"
AUDIO_INPUT_MIME_TYPE = "audio/pcm;rate=16000"
IMAGE_MIME_TYPE = "image/jpeg"
VALID_IMAGE_MODES = frozenset({"snapshot", "stream"})
VALID_VISION_SOURCES = frozenset({"cam", "screen"})


def build_vision_state_notice(active: bool, source: str = "cam") -> types.Content:
    """Build a non-turn-completing context notice telling Gemini if vision is ON or OFF."""
    label = "screen share" if source == "screen" else "camera"
    if active:
        text = (
            f"[SYSTEM VISION STATE: The user's {label} feed is now ON. "
            "Inspect only newly arriving live visual frames from this point forward.]"
        )
    else:
        text = (
            f"[SYSTEM VISION STATE: The user's {label} feed is currently OFF. "
            "Live visual input is disabled. Do NOT describe, guess, or rely on "
            "any previous video frames. If the user asks what you see or asks "
            "about anything visual, tell them the camera/screen feed is off and "
            "ask them to turn on the video feed to verify.]"
        )
    return types.Content(role="user", parts=[types.Part.from_text(text=text)])


def decode_base64_payload(data: Any, label: str = "payload") -> bytes:
    """Decode a strict base64 string into raw bytes."""
    if not isinstance(data, str) or not data.strip():
        raise ValueError(f"Invalid {label}: expected a non-empty base64 string.")
    try:
        raw_bytes = base64.b64decode(data.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"Invalid {label}: malformed base64 data.") from exc
    if not raw_bytes:
        raise ValueError(f"Invalid {label}: decoded payload is empty.")
    return raw_bytes


def validate_and_build_audio_blob(data: Any) -> types.Blob:
    """Validate base64 16 kHz PCM audio and wrap it in a Gemini GenAI Blob."""
    raw_bytes = decode_base64_payload(data, label="audio")
    return types.Blob(data=raw_bytes, mime_type=AUDIO_INPUT_MIME_TYPE)


def validate_and_build_image_blob(
    data: Any,
    max_bytes: int = MAX_IMAGE_BYTES,
) -> types.Blob:
    """Validate base64 JPEG payload (header + byte limit) and build a GenAI Blob."""
    raw_bytes = decode_base64_payload(data, label="image")
    if len(raw_bytes) > max_bytes:
        raise ValueError(
            f"Image payload exceeds maximum allowed size of {max_bytes} bytes "
            f"(got {len(raw_bytes)} bytes)."
        )
    if not raw_bytes.startswith(JPEG_MAGIC_HEADER):
        raise ValueError("Invalid image payload: missing JPEG magic header bytes.")
    return types.Blob(data=raw_bytes, mime_type=IMAGE_MIME_TYPE)


def build_run_config() -> RunConfig:
    """Build ADK RunConfig for bidirectional audio+vision streaming with transcripts."""
    return RunConfig(
        streaming_mode=StreamingMode.BIDI,
        response_modalities=["AUDIO"],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
    )


def handle_client_message(
    message: dict[str, Any],
    live_request_queue: LiveRequestQueue,
) -> dict[str, Any] | None:
    """Validate and dispatch a single upstream client WebSocket JSON message.

    Returns an immediate JSON response dict (for example on ``ping``), or ``None``
    when the payload was forwarded to ``live_request_queue``.
    """
    if not isinstance(message, dict):
        raise ValueError("Client message must be a JSON object.")

    msg_type = message.get("type")
    if msg_type == "ping":
        return {"type": "pong", "ts": message.get("ts")}

    if msg_type == "audio":
        blob = validate_and_build_audio_blob(message.get("data"))
        live_request_queue.send_realtime(blob)
        return None

    if msg_type == "image":
        mode = message.get("mode", "snapshot")
        if mode not in VALID_IMAGE_MODES:
            raise ValueError(f"Unsupported image mode: {mode!r}")
        blob = validate_and_build_image_blob(message.get("data"))
        live_request_queue.send_realtime(blob)
        return None

    if msg_type == "vision_state":
        active = message.get("active")
        if not isinstance(active, bool):
            raise ValueError("Invalid vision_state: 'active' must be a boolean.")
        source = message.get("source", "cam")
        if source not in VALID_VISION_SOURCES:
            raise ValueError(f"Unsupported vision source: {source!r}")
        live_request_queue.send_content(
            build_vision_state_notice(active=active, source=source),
            partial=True,
        )
        return None

    raise ValueError(f"Unsupported message type: {msg_type!r}")


def serialize_adk_event(event: Event) -> list[dict[str, Any]]:
    """Convert an ADK Event into zero or more WebSocket JSON frames for the UI."""
    frames: list[dict[str, Any]] = []

    if getattr(event, "interrupted", False):
        frames.append({"type": "interrupted"})

    input_tx = getattr(event, "input_transcription", None)
    if input_tx and getattr(input_tx, "text", None):
        frames.append(
            {
                "type": "transcript",
                "role": "user",
                "text": input_tx.text,
                "finished": bool(getattr(input_tx, "finished", False)),
            }
        )

    output_tx = getattr(event, "output_transcription", None)
    if output_tx and getattr(output_tx, "text", None):
        frames.append(
            {
                "type": "transcript",
                "role": "agent",
                "text": output_tx.text,
                "finished": bool(getattr(output_tx, "finished", False)),
            }
        )

    content = getattr(event, "content", None)
    parts = getattr(content, "parts", None) if content else None
    if parts:
        for part in parts:
            inline_data = getattr(part, "inline_data", None)
            if (
                inline_data
                and getattr(inline_data, "data", None)
                and getattr(inline_data, "mime_type", None)
                and inline_data.mime_type.startswith("audio/pcm")
            ):
                encoded_audio = base64.b64encode(inline_data.data).decode("ascii")
                frames.append({"type": "audio", "data": encoded_audio})

            func_resp = getattr(part, "function_response", None)
            if func_resp and getattr(func_resp, "name", None):
                resp = getattr(func_resp, "response", None) or {}
                if func_resp.name == "send_resource_link" and resp.get("status") == "sent":
                    frames.append(
                        {
                            "type": "resource_link",
                            "title": resp.get("title", ""),
                            "url": resp.get("url", ""),
                            "description": resp.get("description", ""),
                            "category": resp.get("category", "reference"),
                        }
                    )
                elif func_resp.name in ("gcp_assistant", "learning_assistant"):
                    frames.append(
                        {
                            "type": "tool_event",
                            "tool": func_resp.name,
                            "data": resp,
                        }
                    )

    if getattr(event, "error_message", None):
        frames.append({"type": "error", "message": event.error_message})

    if getattr(event, "turn_complete", False):
        frames.append({"type": "turn_complete"})

    return frames


def _has_live_credentials() -> bool:
    """Return True if Gemini API key or Vertex AI mode is configured."""
    use_vertex = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "FALSE").strip().upper() == "TRUE"
    api_key = os.getenv("GOOGLE_API_KEY", "").strip()
    return use_vertex or (bool(api_key) and api_key != "your_key_here")


async def _safe_send_json(websocket: WebSocket, payload: dict[str, Any]) -> None:
    """Send JSON over WebSocket without raising on closed transport."""
    try:
        await websocket.send_json(payload)
    except Exception:
        pass


async def run_live_websocket_session(
    websocket: WebSocket,
    runner: Runner | None = None,
    session_service: InMemorySessionService | None = None,
) -> None:
    """Run bidirectional ADK Live session loops for a connected WebSocket client."""
    await websocket.accept()

    active_session_service = session_service or InMemorySessionService()
    active_runner = runner or Runner(
        app_name=APP_NAME,
        agent=root_agent,
        session_service=active_session_service,
    )

    user_id = f"user-{uuid.uuid4().hex[:8]}"
    session_id = f"session-{uuid.uuid4().hex[:12]}"
    await active_session_service.create_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=session_id,
    )

    live_request_queue = LiveRequestQueue()
    run_config = build_run_config()
    disconnect_event = asyncio.Event()
    vision_frames_received = 0
    audio_chunks_received = 0
    vision_active = False

    async def upstream_loop() -> None:
        nonlocal vision_frames_received, audio_chunks_received, vision_active
        try:
            while True:
                raw_text = await websocket.receive_text()
                try:
                    payload = json.loads(raw_text)
                    if isinstance(payload, dict) and payload.get("type") == "image":
                        if not vision_active:
                            await websocket.send_json(
                                {
                                    "type": "vision_status",
                                    "mode": "off",
                                    "frames_received": vision_frames_received,
                                    "message": "Vision feed is off; frame ignored.",
                                }
                            )
                            continue

                    immediate_reply = handle_client_message(payload, live_request_queue)
                    if immediate_reply is not None:
                        await websocket.send_json(immediate_reply)
                    elif isinstance(payload, dict) and payload.get("type") == "vision_state":
                        vision_active = bool(payload.get("active"))
                        source = payload.get("source", "cam")
                        await websocket.send_json(
                            {
                                "type": "vision_status",
                                "mode": "on" if vision_active else "off",
                                "frames_received": vision_frames_received,
                                "message": (
                                    f"{'Screen share' if source == 'screen' else 'Camera'} feed is ON."
                                    if vision_active
                                    else f"{'Screen share' if source == 'screen' else 'Camera'} feed is OFF."
                                ),
                            }
                        )
                    elif isinstance(payload, dict) and payload.get("type") == "audio":
                        audio_chunks_received += 1
                        if audio_chunks_received == 1 or audio_chunks_received % 250 == 0:
                            logger.info(
                                "Session %s received %d upstream audio chunks",
                                session_id,
                                audio_chunks_received,
                            )
                    elif isinstance(payload, dict) and payload.get("type") == "image":
                        # Forwarded to Gemini Live only; never stored or echoed back to the UI.
                        vision_frames_received += 1
                        mode = payload.get("mode", "snapshot")
                        status_msg = (
                            f"Your snapshot is captured (#{vision_frames_received})."
                            if mode == "snapshot"
                            else f"Live stream frame #{vision_frames_received} captured."
                        )
                        await websocket.send_json(
                            {
                                "type": "vision_status",
                                "mode": mode,
                                "frames_received": vision_frames_received,
                                "message": status_msg,
                            }
                        )
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "message": str(exc)})
        except WebSocketDisconnect:
            disconnect_event.set()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Upstream WebSocket error: %s", exc)
            disconnect_event.set()

    async def downstream_loop() -> None:
        if not _has_live_credentials() and runner is None:
            await _safe_send_json(
                websocket,
                {
                    "type": "error",
                    "code": "missing_api_key",
                    "message": (
                        "GOOGLE_API_KEY is not configured. Add a valid key in "
                        "backend/.env to start Gemini Live audio and vision streaming."
                    ),
                },
            )
            await disconnect_event.wait()
            return

        try:
            async for event in active_runner.run_live(
                user_id=user_id,
                session_id=session_id,
                live_request_queue=live_request_queue,
                run_config=run_config,
            ):
                for frame in serialize_adk_event(event):
                    await websocket.send_json(frame)
        except asyncio.CancelledError:
            raise
        except WebSocketDisconnect:
            disconnect_event.set()
        except Exception as exc:
            logger.exception("Downstream ADK live error: %s", exc)
            await _safe_send_json(
                websocket,
                {"type": "error", "message": f"Gemini Live error: {exc}"},
            )
            await disconnect_event.wait()

    upstream_task = asyncio.create_task(upstream_loop(), name="ws-upstream")
    downstream_task = asyncio.create_task(downstream_loop(), name="adk-downstream")

    try:
        done, pending = await asyncio.wait(
            {upstream_task, downstream_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in done:
            if not task.cancelled():
                exc = task.exception()
                if exc is not None:
                    logger.error("Session task exited with error: %s", exc)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    finally:
        for task in (upstream_task, downstream_task):
            if not task.done():
                task.cancel()
        await asyncio.gather(upstream_task, downstream_task, return_exceptions=True)
        live_request_queue.close()
