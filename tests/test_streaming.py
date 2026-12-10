"""Offline unit tests for streaming validation, Blob creation, and ADK event serialization."""

from __future__ import annotations

import base64
from types import SimpleNamespace

import pytest
from google.adk.agents.run_config import StreamingMode
from google.adk.utils import model_name_utils

from backend.streaming import (
    AUDIO_INPUT_MIME_TYPE,
    IMAGE_MIME_TYPE,
    JPEG_MAGIC_HEADER,
    MAX_AUDIO_BYTES,
    MAX_IMAGE_BYTES,
    build_run_config,
    handle_client_message,
    serialize_adk_event,
    validate_and_build_audio_blob,
    validate_and_build_image_blob,
)


class SpyLiveRequestQueue:
    """In-memory test double recording send_realtime and send_content calls."""

    def __init__(self):
        self.sent_blobs = []
        self.sent_contents = []

    def send_realtime(self, blob):
        self.sent_blobs.append(blob)

    def send_content(self, content, partial=False):
        self.sent_contents.append((content, partial))


def _make_b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def test_validate_and_build_image_blob_accepts_valid_jpeg():
    """Valid JPEG bytes produce a Blob with image/jpeg mime type."""
    jpeg_bytes = JPEG_MAGIC_HEADER + b"\xe0\x00\x10JFIF\x00\x01\xff\xd9"
    blob = validate_and_build_image_blob(_make_b64(jpeg_bytes))
    assert blob.mime_type == IMAGE_MIME_TYPE
    assert blob.data == jpeg_bytes


def test_validate_and_build_image_blob_rejects_invalid_header():
    """Non-JPEG magic headers (such as PNG) raise ValueError."""
    png_bytes = b"\x89PNG\r\n\x1a\nfake_png_payload"
    with pytest.raises(ValueError, match="JPEG magic header"):
        validate_and_build_image_blob(_make_b64(png_bytes))


def test_validate_and_build_image_blob_rejects_oversized_frame():
    """Payloads exceeding MAX_IMAGE_BYTES raise ValueError."""
    oversized = JPEG_MAGIC_HEADER + (b"\x00" * MAX_IMAGE_BYTES)
    assert len(oversized) > MAX_IMAGE_BYTES
    with pytest.raises(ValueError, match="maximum allowed size"):
        validate_and_build_image_blob(_make_b64(oversized))


def test_validate_and_build_image_blob_rejects_malformed_base64():
    """Invalid base64 strings raise ValueError."""
    with pytest.raises(ValueError, match="malformed base64"):
        validate_and_build_image_blob("not-valid-base64!!!")


def test_validate_and_build_audio_blob_creates_16khz_pcm_blob():
    """Valid PCM bytes produce an audio/pcm;rate=16000 Blob and reject oversized payloads."""
    pcm = b"\x00\x01\xff\x7f" * 16
    blob = validate_and_build_audio_blob(_make_b64(pcm))
    assert blob.mime_type == AUDIO_INPUT_MIME_TYPE
    assert blob.data == pcm

    oversized_pcm = b"\x00" * (MAX_AUDIO_BYTES + 2)
    with pytest.raises(ValueError, match="Audio payload exceeds maximum allowed size"):
        validate_and_build_audio_blob(_make_b64(oversized_pcm))


def test_handle_client_message_dispatch():
    """Client messages route ping, audio, image, and vision_state safely."""
    queue = SpyLiveRequestQueue()

    pong = handle_client_message({"type": "ping", "ts": 999}, queue)
    assert pong == {"type": "pong", "ts": 999}
    assert len(queue.sent_blobs) == 0

    pcm_b64 = _make_b64(b"\x10\x00\x20\x00")
    assert handle_client_message({"type": "audio", "data": pcm_b64}, queue) is None
    assert queue.sent_blobs[-1].mime_type == AUDIO_INPUT_MIME_TYPE

    jpeg_b64 = _make_b64(JPEG_MAGIC_HEADER + b"\xe0\x00\x10JFIF\xff\xd9")
    assert (
        handle_client_message({"type": "image", "data": jpeg_b64, "mode": "snapshot"}, queue)
        is None
    )
    assert queue.sent_blobs[-1].mime_type == IMAGE_MIME_TYPE

    assert (
        handle_client_message({"type": "image", "data": jpeg_b64, "mode": "stream"}, queue)
        is None
    )
    assert len(queue.sent_blobs) == 3

    with pytest.raises(ValueError, match="Unsupported image mode"):
        handle_client_message({"type": "image", "data": jpeg_b64, "mode": "burst"}, queue)

    assert (
        handle_client_message({"type": "vision_state", "active": False, "source": "cam"}, queue)
        is None
    )
    assert len(queue.sent_contents) == 1
    content, partial = queue.sent_contents[0]
    assert partial is True
    assert "OFF" in content.parts[0].text

    with pytest.raises(ValueError, match="must be a boolean"):
        handle_client_message({"type": "vision_state", "active": "yes", "source": "cam"}, queue)


def test_build_run_config_enables_bidi_audio_and_transcriptions():
    """RunConfig uses BIDI streaming, AUDIO modality, and input/output transcription."""
    config = build_run_config()
    assert config.streaming_mode == StreamingMode.BIDI
    assert any(str(m).endswith("AUDIO") for m in config.response_modalities)
    assert config.input_audio_transcription is not None
    assert config.output_audio_transcription is not None


def test_serialize_adk_event_handles_interrupted_transcript_and_audio():
    """Interrupted, input/output transcript, and 24 kHz PCM frames serialize cleanly."""
    pcm_out = b"\x05\x00\x06\x00"
    event = SimpleNamespace(
        interrupted=True,
        input_transcription=SimpleNamespace(text="Hold on", finished=True),
        output_transcription=SimpleNamespace(text="Sure, stopping now.", finished=False),
        content=SimpleNamespace(
            parts=[
                SimpleNamespace(
                    inline_data=SimpleNamespace(
                        mime_type="audio/pcm;rate=24000",
                        data=pcm_out,
                    )
                )
            ]
        ),
        error_message=None,
        turn_complete=False,
    )

    frames = serialize_adk_event(event)
    assert frames[0] == {"type": "interrupted"}
    assert frames[1] == {
        "type": "transcript",
        "role": "user",
        "text": "Hold on",
        "finished": True,
    }
    assert frames[2] == {
        "type": "transcript",
        "role": "agent",
        "text": "Sure, stopping now.",
        "finished": False,
    }
    assert frames[3] == {
        "type": "audio",
        "data": base64.b64encode(pcm_out).decode("ascii"),
    }


def test_serialize_adk_event_handles_tool_responses():
    """Tool function_response parts serialize into resource_link and tool_event frames."""
    event = SimpleNamespace(
        interrupted=False,
        input_transcription=None,
        output_transcription=None,
        content=SimpleNamespace(
            parts=[
                SimpleNamespace(
                    inline_data=None,
                    function_response=SimpleNamespace(
                        name="send_resource_link",
                        response={
                            "status": "sent",
                            "title": "Cloud Run Docs",
                            "url": "https://cloud.google.com/run/docs",
                            "description": "Serverless containers",
                            "category": "docs",
                        },
                    ),
                ),
                SimpleNamespace(
                    inline_data=None,
                    function_response=SimpleNamespace(
                        name="learning_assistant",
                        response={"status": "ok", "mode": "quiz", "topic": "GKE"},
                    ),
                ),
            ]
        ),
        error_message=None,
        turn_complete=False,
    )

    frames = serialize_adk_event(event)
    assert frames[0] == {
        "type": "resource_link",
        "title": "Cloud Run Docs",
        "url": "https://cloud.google.com/run/docs",
        "description": "Serverless containers",
        "category": "docs",
    }
    assert frames[1] == {
        "type": "tool_event",
        "tool": "learning_assistant",
        "data": {"status": "ok", "mode": "quiz", "topic": "GKE"},
    }


def test_modern_gemini_live_detection_includes_gemini_4_live():
    """ADK Live detection enables modern audio=/video= routing for gemini-4-live."""
    assert model_name_utils._is_gemini_3_x_live("gemini-4-live") is True
    assert model_name_utils._is_gemini_3_x_live("gemini-3.0-live") is True
    assert (
        model_name_utils._is_gemini_3_x_live(
            "gemini-2.5-flash-native-audio-preview-09-2025"
        )
        is False
    )
