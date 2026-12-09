"""FastAPI entrypoint for Athena Vision Live."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from backend.streaming import run_live_websocket_session

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(
    title="Athena Vision Live",
    description="Real-time multimodal voice-and-vision AI assistant powered by Google ADK and Gemini Live.",
    version="1.0.0",
)

_allowed_origins_raw = os.getenv("ALLOWED_ORIGINS", "*").strip()
_allowed_origins = (
    ["*"]
    if _allowed_origins_raw == "*"
    else [origin.strip() for origin in _allowed_origins_raw.split(",") if origin.strip()]
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["*"],
)


@app.middleware("http")
async def revalidate_frontend_assets(request: Request, call_next) -> Response:
    """Ensure browser refreshes always revalidate updated frontend JS/CSS/HTML."""
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.endswith((".js", ".css", ".html")):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.api_route("/health", methods=["GET", "HEAD"])
async def health() -> dict[str, str]:
    """Liveness health check endpoint for Render, Cloud Run, and uptime monitors."""
    return {"status": "ok"}


@app.get("/")
async def serve_index() -> FileResponse:
    """Serve the zero-text-box 3-panel tactical UI."""
    return FileResponse(FRONTEND_DIR / "index.html")


@app.websocket("/ws/live")
async def websocket_live_endpoint(websocket: WebSocket) -> None:
    """Bidirectional WebSocket endpoint bridging browser audio/vision and ADK."""
    await run_live_websocket_session(websocket)


if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR)), name="frontend-static")
