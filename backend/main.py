"""FastAPI entrypoint for Athena Vision Live."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Awaitable, Callable

from fastapi import FastAPI, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from backend.streaming import run_live_websocket_session

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
_CACHE_REVALIDATE_EXTS = (".js", ".css", ".html")

app = FastAPI(
    title="Athena Vision Live",
    description="Real-time multimodal voice-and-vision AI assistant powered by Google ADK and Gemini Live.",
    version="1.0.0",
)

_allowed_origins_raw = os.getenv("ALLOWED_ORIGINS", "").strip()
if _allowed_origins_raw:
    _allowed_origins = [
        origin.strip()
        for origin in _allowed_origins_raw.split(",")
        if origin.strip() and origin.strip() != "*"
    ]
    if _allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=_allowed_origins,
            allow_credentials=False,
            allow_methods=["GET", "HEAD", "OPTIONS"],
            allow_headers=["Content-Type"],
        )


@app.middleware("http")
async def apply_security_and_cache_headers(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    """Attach defensive security headers and cache revalidation on static files."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    path = request.url.path
    if path == "/" or path.endswith(_CACHE_REVALIDATE_EXTS):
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
