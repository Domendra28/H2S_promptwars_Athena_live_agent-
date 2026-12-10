"""Offline API, security header, accessibility, and WebSocket tests for Athena Vision Live."""

from __future__ import annotations

import base64
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

import backend.streaming as streaming_module
from backend.main import app


client = TestClient(app)


def test_health_endpoint_and_security_headers():
    """Verify GET/HEAD /health, defensive headers, and no wildcard CORS by default."""
    response = client.get("/health", headers={"Origin": "https://untrusted.example"})
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert "access-control-allow-origin" not in response.headers
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("x-frame-options") == "SAMEORIGIN"
    assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

    head_response = client.head("/health")
    assert head_response.status_code == 200


def test_index_html_accessibility_and_zero_text_inputs():
    """Verify semantic h1, skip-link, Canvas sections, and zero text input boxes."""
    response = client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    html = response.text
    assert "<h1" in html
    assert "skip-link" in html
    assert "ATHENA" in html
    assert "CONVERSATIONAL LOG" in html
    assert "VISUAL CANVAS" in html
    assert "LIVE SESSION" in html
    assert "<textarea" not in html.lower()
    assert 'type="text"' not in html.lower()
    assert "type='text'" not in html.lower()
    assert "CAPTURED SNAPSHOT" not in html
    assert "snapshot-preview" not in html
    assert 'id="btn-snapshot"' not in html
    assert "CAPTURE LOG" in html
    assert "vision-log-list" in html
    assert "RESOURCES &amp; LINKS" in html
    assert "resource-list" in html


def test_static_assets_served_and_no_inner_html():
    """Verify all frontend static modules serve cleanly with zero innerHTML sinks."""
    asset_paths = [
        "/config.js",
        "/styles.css",
        "/ui.js",
        "/app.js",
        "/vision.js",
        "/audio/worklet-loader.js",
        "/audio/mic-processor.js",
        "/audio/playback-processor.js",
        "/audio/player.js",
    ]
    for path in asset_paths:
        response = client.get(path)
        assert response.status_code == 200, f"Expected 200 for {path}"
        assert len(response.text) > 0
        if path.endswith(".js"):
            assert "innerHTML" not in response.text


def test_websocket_handshake_vision_gating_and_error_handling(monkeypatch):
    """Verify offline WebSocket handshake, ping/pong, vision gating, and frame limits."""
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("GOOGLE_GENAI_USE_VERTEXAI", "FALSE")

    with client.websocket_connect("/ws/live") as ws:
        first_msg = ws.receive_json()
        assert first_msg["type"] == "error"
        assert first_msg["code"] == "missing_api_key"

        ws.send_json({"type": "ping", "ts": 12345.67})
        assert ws.receive_json() == {"type": "pong", "ts": 12345.67}

        valid_jpeg_b64 = base64.b64encode(
            b"\xff\xd8\xff\xe0\x00\x10JFIF\xff\xd9"
        ).decode("ascii")
        ws.send_json({"type": "image", "data": valid_jpeg_b64, "mode": "snapshot"})
        assert ws.receive_json() == {
            "type": "vision_status",
            "mode": "off",
            "frames_received": 0,
            "message": "Vision feed is off; frame ignored.",
        }

        ws.send_json({"type": "vision_state", "active": True, "source": "cam"})
        assert ws.receive_json() == {
            "type": "vision_status",
            "mode": "on",
            "frames_received": 0,
            "message": "Camera feed is ON.",
        }

        ws.send_json({"type": "image", "data": valid_jpeg_b64, "mode": "snapshot"})
        vision_status = ws.receive_json()
        assert vision_status == {
            "type": "vision_status",
            "mode": "snapshot",
            "frames_received": 1,
            "message": "Your snapshot is captured (#1).",
        }
        assert "data" not in vision_status

        ws.send_json({"type": "vision_state", "active": False, "source": "cam"})
        assert ws.receive_json() == {
            "type": "vision_status",
            "mode": "off",
            "frames_received": 1,
            "message": "Camera feed is OFF.",
        }

        ws.send_json({"type": "unknown_op"})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert "Unsupported message type" in err["message"]


def test_websocket_streams_mocked_adk_events(monkeypatch):
    """Verify downstream transcript, 24 kHz PCM audio, and turn_complete streaming."""
    pcm_chunk = b"\x01\x00\x02\x00"

    class FakeSessionService:
        """Minimal async session service stub for offline WebSocket testing."""

        async def create_session(self, **kwargs):
            return SimpleNamespace(**kwargs)

    class FakeRunner:
        """Minimal async runner stub yielding transcript and audio events."""

        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def run_live(self, **kwargs):
            yield SimpleNamespace(
                input_transcription=SimpleNamespace(text="What is this?", finished=True),
                output_transcription=None,
                content=None,
                interrupted=False,
                error_message=None,
                turn_complete=False,
            )
            yield SimpleNamespace(
                input_transcription=None,
                output_transcription=SimpleNamespace(
                    text="That is a circuit board.", finished=True
                ),
                content=SimpleNamespace(
                    parts=[
                        SimpleNamespace(
                            inline_data=SimpleNamespace(
                                mime_type="audio/pcm;rate=24000",
                                data=pcm_chunk,
                            ),
                            function_response=None,
                        )
                    ]
                ),
                interrupted=False,
                error_message=None,
                turn_complete=True,
            )

    monkeypatch.setenv("GOOGLE_API_KEY", "test-offline-key")
    monkeypatch.setattr(streaming_module, "InMemorySessionService", FakeSessionService)
    monkeypatch.setattr(streaming_module, "Runner", FakeRunner)

    with client.websocket_connect("/ws/live") as ws:
        assert ws.receive_json() == {
            "type": "transcript",
            "role": "user",
            "text": "What is this?",
            "finished": True,
        }
        assert ws.receive_json() == {
            "type": "transcript",
            "role": "agent",
            "text": "That is a circuit board.",
            "finished": True,
        }
        assert ws.receive_json() == {
            "type": "audio",
            "data": base64.b64encode(pcm_chunk).decode("ascii"),
        }
        assert ws.receive_json() == {"type": "turn_complete"}
