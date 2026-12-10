"""Protocol validation, GenAI Blob construction, and ADK event serialization."""

from __future__ import annotations

import base64
import binascii
from typing import Any, Callable

from google.adk.agents import LiveRequestQueue
from google.adk.agents.run_config import RunConfig, StreamingMode
from google.adk.events.event import Event
from google.adk.utils import model_name_utils as _adk_model_name_utils
from google.genai import types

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
    """Extend ADK 2.7.0 Live input routing to support Gemini 4.x Live models."""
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

    setattr(_is_modern_gemini_live, "_athena_patched", True)
    setattr(_adk_model_name_utils, "_is_gemini_3_x_live", _is_modern_gemini_live)


patch_adk_gemini_4_live_support()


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


def _handle_ping(
    message: dict[str, Any],
    _queue: LiveRequestQueue,
) -> dict[str, Any]:
    """Return immediate pong latency echo."""
    return {"type": "pong", "ts": message.get("ts")}


def _handle_audio(
    message: dict[str, Any],
    live_request_queue: LiveRequestQueue,
) -> None:
    """Validate and forward 16 kHz PCM audio to ADK."""
    live_request_queue.send_realtime(validate_and_build_audio_blob(message.get("data")))


def _handle_image(
    message: dict[str, Any],
    live_request_queue: LiveRequestQueue,
) -> None:
    """Validate and forward 768x768 JPEG frame to ADK."""
    mode = message.get("mode", "snapshot")
    if mode not in VALID_IMAGE_MODES:
        raise ValueError(f"Unsupported image mode: {mode!r}")
    live_request_queue.send_realtime(validate_and_build_image_blob(message.get("data")))


def _handle_vision_state(
    message: dict[str, Any],
    live_request_queue: LiveRequestQueue,
) -> None:
    """Validate and forward non-turn-completing vision ON/OFF state to ADK."""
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


_CLIENT_MESSAGE_HANDLERS: dict[
    str, Callable[[dict[str, Any], LiveRequestQueue], dict[str, Any] | None]
] = {
    "ping": _handle_ping,
    "audio": _handle_audio,
    "image": _handle_image,
    "vision_state": _handle_vision_state,
}


def handle_client_message(
    message: dict[str, Any],
    live_request_queue: LiveRequestQueue,
) -> dict[str, Any] | None:
    """Validate and dispatch a single upstream client WebSocket JSON message."""
    if not isinstance(message, dict):
        raise ValueError("Client message must be a JSON object.")

    msg_type = message.get("type")
    handler = _CLIENT_MESSAGE_HANDLERS.get(msg_type) if isinstance(msg_type, str) else None
    if handler is None:
        raise ValueError(f"Unsupported message type: {msg_type!r}")
    return handler(message, live_request_queue)


def _serialize_tool_response(func_resp: Any) -> dict[str, Any] | None:
    """Serialize ADK function_response payloads for Visual Canvas rendering."""
    name = getattr(func_resp, "name", None)
    if not name:
        return None
    resp = getattr(func_resp, "response", None) or {}
    if name == "send_resource_link" and resp.get("status") == "sent":
        return {
            "type": "resource_link",
            "title": resp.get("title", ""),
            "url": resp.get("url", ""),
            "description": resp.get("description", ""),
            "category": resp.get("category", "reference"),
        }
    if name in ("gcp_assistant", "learning_assistant"):
        return {"type": "tool_event", "tool": name, "data": resp}
    return None


def _serialize_part(part: Any) -> dict[str, Any] | None:
    """Serialize a single ADK Content part (24 kHz PCM audio or tool response)."""
    inline_data = getattr(part, "inline_data", None)
    mime_type = getattr(inline_data, "mime_type", None) if inline_data else None
    audio_bytes = getattr(inline_data, "data", None) if inline_data else None
    if audio_bytes and mime_type and mime_type.startswith("audio/pcm"):
        return {
            "type": "audio",
            "data": base64.b64encode(audio_bytes).decode("ascii"),
        }

    func_resp = getattr(part, "function_response", None)
    return _serialize_tool_response(func_resp) if func_resp else None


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
