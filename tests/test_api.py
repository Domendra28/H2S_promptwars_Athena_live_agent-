"""Offline API and WebSocket tests for Athena Vision Live."""

from __future__ import annotations

import base64
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

import backend.streaming as streaming_module
from backend.main import app


client = TestClient(app)


def test_health_endpoint():
    response = client.get("/health", headers={"Origin": "https://example.vercel.app"})
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers.get("access-control-allow-origin") == "*"

    head_response = client.head("/health")
    assert head_response.status_code == 200


def test_index_html_served_without_text_inputs():
    response = client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    html = response.text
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


def test_static_assets_served():
    asset_paths = [
        "/config.js",
        "/styles.css",
        "/app.js",
        "/vision.js",
        "/audio/mic-processor.js",
        "/audio/playback-processor.js",
        "/audio/player.js",
    ]
    for path in asset_paths:
        response = client.get(path)
        assert response.status_code == 200, f"Expected 200 for {path}"
        assert len(response.text) > 0


def test_websocket_handshake_and_ping_pong_offline(monkeypatch):
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("GOOGLE_GENAI_USE_VERTEXAI", "FALSE")

    with client.websocket_connect("/ws/live") as ws:
        # Downstream notifies cleanly when GOOGLE_API_KEY is absent
        first_msg = ws.receive_json()
        assert first_msg["type"] == "error"
        assert first_msg["code"] == "missing_api_key"

        # Upstream ping -> immediate pong latency echo
        ws.send_json({"type": "ping", "ts": 12345.67})
        pong = ws.receive_json()
        assert pong == {"type": "pong", "ts": 12345.67}

        # Image frames sent while vision_active is False are ignored safely
        valid_jpeg_b64 = base64.b64encode(b"\xff\xd8\xff\xe0\x00\x10JFIF\xff\xd9").decode("ascii")
        ws.send_json({"type": "image", "data": valid_jpeg_b64, "mode": "snapshot"})
        ignored_status = ws.receive_json()
        assert ignored_status == {
            "type": "vision_status",
            "mode": "off",
            "frames_received": 0,
            "message": "Vision feed is off; frame ignored.",
        }

        # Enable vision_state -> image is forwarded and acknowledged with vision_status
        ws.send_json({"type": "vision_state", "active": True, "source": "cam"})
        on_status = ws.receive_json()
        assert on_status == {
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

        # Disable vision_state -> subsequent image frames are blocked again
        ws.send_json({"type": "vision_state", "active": False, "source": "cam"})
        off_status = ws.receive_json()
        assert off_status == {
            "type": "vision_status",
            "mode": "off",
            "frames_received": 1,
            "message": "Camera feed is OFF.",
        }


def test_websocket_streams_mocked_adk_events(monkeypatch):
    pcm_chunk = b"\x01\x00\x02\x00"

    class FakeSessionService:
        async def create_session(self, **kwargs):
            return SimpleNamespace(**kwargs)

    class FakeRunner:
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
                output_transcription=SimpleNamespace(text="That is a circuit board.", finished=True),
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
        msg1 = ws.receive_json()
        assert msg1 == {
            "type": "transcript",
            "role": "user",
            "text": "What is this?",
            "finished": True,
        }

        msg2 = ws.receive_json()
        assert msg2 == {
            "type": "transcript",
            "role": "agent",
            "text": "That is a circuit board.",
            "finished": True,
        }

        msg3 = ws.receive_json()
        assert msg3 == {
            "type": "audio",
            "data": base64.b64encode(pcm_chunk).decode("ascii"),
        }

        msg4 = ws.receive_json()
        assert msg4 == {"type": "turn_complete"}
