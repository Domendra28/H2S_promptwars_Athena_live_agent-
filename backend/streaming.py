"""Bidirectional streaming session manager, validation, and ADK event bridge."""

from __future__ import annotations

import asyncio
import base64
import binascii
from dataclasses import dataclass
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

APP_NAME = "athena_vision_live"
MAX_IMAGE_BYTES = 1_048_576  # 1 MiB
MAX_AUDIO_BYTES = 262_144  # 256 KiB per realtime PCM frame
MAX_WS_MESSAGE_BYTES = 1_500_000  # Upper bound for raw JSON text frames
JPEG_MAGIC_HEADER = b"\xff\xd8\xff"
AUDIO_INPUT_MIME_TYPE = "audio/pcm;rate=16000"
IMAGE_MIME_TYPE = "image/jpeg"
VALID_IMAGE_MODES = frozenset({"snapshot", "stream"})
VALID_VISION_SOURCES = frozenset({"cam", "screen"})


def patch_adk_gemini_4_live_support() -> None:
    """Extend ADK 2.7.0 Live input routing to support Gemini 4.x Live models.

    ADK 2.7.0 only enables ``send_realtime_input(audio=..., video=...)`` for
    ``gemini-3.*-live``; without this guard, ``gemini-4-live`` falls back to
    the legacy ``media=`` parameter and silently drops realtime audio/video.
    """
    orig_check = _adk_model_name_utils._is_gemini_3_x_live
    if getattr(orig_check, "_athena_patched", False):
        return

    def _is_modern_gemini_live(model_string: str | None) -> bool:
        """Return True for Gemini 3.x+ or Gemini 4.x+ Live model identifiers."""
        if orig_check(model_string):
            return True
        if not model_string:
            return False
        model_name = _adk_model_name_utils.extract_model_name(model_string)
        return model_name.startswith("gemini-4") and "-live" in model_name

    _is_modern_gemini_live._athena_patched = True  # type: ignore[attr-defined]
    _adk_model_name_utils._is_gemini_3_x_live = _is_modern_gemini_live


patch_adk_gemini_4_live_support()


@dataclass
class _SessionState:
    """Mutable per-WebSocket session counters and vision gate state."""

    session_id: str
    vision_active: bool = False
    vision_frames_received: int = 0
    audio_chunks_received: int = 0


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


def validate_and_build_audio_blob(
    data: Any,
    max_bytes: int = MAX_AUDIO_BYTES,
) -> types.Blob:
    """Validate base64 16 kHz PCM audio and wrap it in a Gemini GenAI Blob."""
    raw_bytes = decode_base64_payload(data, label="audio")
    if len(raw_bytes) > max_bytes:
        raise ValueError(
            f"Audio payload exceeds maximum allowed size of {max_bytes} bytes."
        )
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


def _serialize_part(part: Any) -> dict[str, Any] | None:
    """Serialize a single ADK Content part (24 kHz PCM audio or tool response)."""
    inline_data = getattr(part, "inline_data", None)
    if (
        inline_data
        and getattr(inline_data, "data", None)
        and getattr(inline_data, "mime_type", None)
        and inline_data.mime_type.startswith("audio/pcm")
    ):
        encoded_audio = base64.b64encode(inline_data.data).decode("ascii")
        return {"type": "audio", "data": encoded_audio}

    func_resp = getattr(part, "function_response", None)
    if not func_resp or not getattr(func_resp, "name", None):
        return None

    resp = getattr(func_resp, "response", None) or {}
    if func_resp.name == "send_resource_link" and resp.get("status") == "sent":
        return {
            "type": "resource_link",
            "title": resp.get("title", ""),
            "url": resp.get("url", ""),
            "description": resp.get("description", ""),
            "category": resp.get("category", "reference"),
        }

    if func_resp.name in ("gcp_assistant", "learning_assistant"):
        return {
            "type": "tool_event",
            "tool": func_resp.name,
            "data": resp,
        }

    return None


def serialize_adk_event(event: Event) -> list[dict[str, Any]]:
    """Convert an ADK Event into zero or more WebSocket JSON frames for the UI."""
    frames: list[dict[str, Any]] = []

    if getattr(event, "interrupted", False):
        frames.append({"type": "interrupted"})

    for attr, role in (("input_transcription", "user"), ("output_transcription", "agent")):
        tx = getattr(event, attr, None)
        if tx and getattr(tx, "text", None):
            frames.append(
                {
                    "type": "transcript",
                    "role": role,
                    "text": tx.text,
                    "finished": bool(getattr(tx, "finished", False)),
                }
            )

    content = getattr(event, "content", None)
    for part in getattr(content, "parts", None) or ():
        serialized = _serialize_part(part)
        if serialized is not None:
            frames.append(serialized)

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
    """Send JSON over WebSocket without raising on an already-closed transport."""
    try:
        await websocket.send_json(payload)
    except (WebSocketDisconnect, RuntimeError, OSError) as exc:
        logger.debug("Skipped WebSocket send on closed connection: %s", exc)


def _build_vision_ack(
    msg_type: str,
    payload: dict[str, Any],
    state: _SessionState,
) -> dict[str, Any] | None:
    """Update session vision counters/gate and return a status ack frame if applicable."""
    if msg_type == "vision_state":
        state.vision_active = bool(payload.get("active"))
        source = payload.get("source", "cam")
        label = "Screen share" if source == "screen" else "Camera"
        return {
            "type": "vision_status",
            "mode": "on" if state.vision_active else "off",
            "frames_received": state.vision_frames_received,
            "message": f"{label} feed is {'ON' if state.vision_active else 'OFF'}.",
        }

    if msg_type == "image":
        state.vision_frames_received += 1
        mode = payload.get("mode", "snapshot")
        status_msg = (
            f"Your snapshot is captured (#{state.vision_frames_received})."
            if mode == "snapshot"
            else f"Live stream frame #{state.vision_frames_received} captured."
        )
        return {
            "type": "vision_status",
            "mode": mode,
            "frames_received": state.vision_frames_received,
            "message": status_msg,
        }

    return None


async def _dispatch_upstream_payload(
    websocket: WebSocket,
    payload: dict[str, Any],
    live_request_queue: LiveRequestQueue,
    state: _SessionState,
) -> None:
    """Apply session vision gating, dispatch payload to ADK, and emit acks."""
    msg_type = payload.get("type") if isinstance(payload, dict) else None

    if msg_type == "image" and not state.vision_active:
        await websocket.send_json(
            {
                "type": "vision_status",
                "mode": "off",
                "frames_received": state.vision_frames_received,
                "message": "Vision feed is off; frame ignored.",
            }
        )
        return

    immediate_reply = handle_client_message(payload, live_request_queue)
    if immediate_reply is not None:
        await websocket.send_json(immediate_reply)
        return

    if msg_type == "audio":
        state.audio_chunks_received += 1
        if state.audio_chunks_received == 1 or state.audio_chunks_received % 250 == 0:
            logger.info(
                "Session %s received %d upstream audio chunks",
                state.session_id,
                state.audio_chunks_received,
            )
        return

    if msg_type in ("vision_state", "image"):
        ack = _build_vision_ack(msg_type, payload, state)
        if ack is not None:
            await websocket.send_json(ack)


async def _upstream_loop(
    websocket: WebSocket,
    live_request_queue: LiveRequestQueue,
    state: _SessionState,
    disconnect_event: asyncio.Event,
) -> None:
    """Receive JSON audio/vision/control frames from WebSocket and route upstream."""
    try:
        while True:
            raw_text = await websocket.receive_text()
            if len(raw_text.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await websocket.send_json(
                    {"type": "error", "message": "WebSocket frame exceeds byte limit."}
                )
                continue
            try:
                payload = json.loads(raw_text)
                await _dispatch_upstream_payload(
                    websocket, payload, live_request_queue, state
                )
            except ValueError as exc:
                await websocket.send_json({"type": "error", "message": str(exc)})
    except WebSocketDisconnect:
        disconnect_event.set()
    except asyncio.CancelledError:
        raise
    except (RuntimeError, OSError) as exc:
        logger.warning("Upstream WebSocket transport closed: %s", exc)
        disconnect_event.set()


async def _downstream_loop(
    websocket: WebSocket,
    active_runner: Runner,
    user_id: str,
    session_id: str,
    live_request_queue: LiveRequestQueue,
    run_config: RunConfig,
    use_default_runner: bool,
    disconnect_event: asyncio.Event,
) -> None:
    """Stream ADK Live events back to the WebSocket client."""
    if use_default_runner and not _has_live_credentials():
        await _safe_send_json(
            websocket,
            {
                "type": "error",
                "code": "missing_api_key",
                "message": (
                    "GOOGLE_API_KEY is not configured. Set GOOGLE_API_KEY in "
                    "your environment or backend/.env to enable Gemini Live."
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
    state = _SessionState(session_id=session_id)

    upstream_task = asyncio.create_task(
        _upstream_loop(websocket, live_request_queue, state, disconnect_event),
        name="ws-upstream",
    )
    downstream_task = asyncio.create_task(
        _downstream_loop(
            websocket,
            active_runner,
            user_id,
            session_id,
            live_request_queue,
            run_config,
            runner is None,
            disconnect_event,
        ),
        name="adk-downstream",
    )

    try:
        done, pending = await asyncio.wait(
            {upstream_task, downstream_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in done:
            if not task.cancelled() and task.exception() is not None:
                logger.error("Session task exited with error: %s", task.exception())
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
