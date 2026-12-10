"""Bidirectional WebSocket session orchestration for Athena Vision Live."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import logging
import os
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from google.adk.agents import LiveRequestQueue
from google.adk.agents.run_config import RunConfig
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService

from backend.agent import root_agent
from backend.protocol import (  # noqa: F401 - re-exported for public callers & tests
    APP_NAME,
    AUDIO_INPUT_MIME_TYPE,
    IMAGE_MIME_TYPE,
    JPEG_MAGIC_HEADER,
    MAX_AUDIO_BYTES,
    MAX_IMAGE_BYTES,
    MAX_WS_MESSAGE_BYTES,
    VALID_IMAGE_MODES,
    VALID_VISION_SOURCES,
    build_run_config,
    build_vision_state_notice,
    decode_base64_payload,
    handle_client_message,
    patch_adk_gemini_4_live_support,
    serialize_adk_event,
    validate_and_build_audio_blob,
    validate_and_build_image_blob,
)

logger = logging.getLogger(__name__)


@dataclass
class _SessionState:
    """Mutable per-WebSocket session counters and vision gate state."""

    session_id: str
    vision_active: bool = False
    vision_frames_received: int = 0
    audio_chunks_received: int = 0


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
    """Update session vision counters/gate and return a status ack frame."""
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
    finally:
        for task in (upstream_task, downstream_task):
            if not task.done():
                task.cancel()
        await asyncio.gather(upstream_task, downstream_task, return_exceptions=True)
        live_request_queue.close()
