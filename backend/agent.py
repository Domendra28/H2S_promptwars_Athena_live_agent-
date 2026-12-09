"""Google ADK Agent definition for Athena Vision Live."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from google.adk.agents import Agent

# Load environment variables from backend/.env or current working directory .env
_BACKEND_ENV = Path(__file__).resolve().parent / ".env"
_ROOT_ENV = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(dotenv_path=_ROOT_ENV, override=False)
load_dotenv(dotenv_path=_BACKEND_ENV, override=False)

GOOGLE_API_KEY: str = os.getenv("GOOGLE_API_KEY", "")
GOOGLE_GENAI_USE_VERTEXAI: str = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "FALSE")
GEMINI_LIVE_MODEL: str = os.getenv(
    "GEMINI_LIVE_MODEL",
    "gemini-2.5-flash-native-audio-preview-09-2025",
)

os.environ.setdefault("GOOGLE_GENAI_USE_VERTEXAI", GOOGLE_GENAI_USE_VERTEXAI)

SYSTEM_INSTRUCTION = (
    "You are Athena, a real-time voice-and-vision AI assistant. "
    "You receive live microphone audio and, only when the user enables video, "
    "camera or screen-share JPEG frames. "
    "Pay strict attention to [SYSTEM VISION STATE] updates: you can ONLY see "
    "when the latest vision state is ON and fresh frames are arriving. "
    "If [SYSTEM VISION STATE] says the camera or screen feed is OFF, or if no "
    "fresh frames have arrived since the feed was turned on, NEVER describe, "
    "guess, or reuse earlier video frames from memory—tell the user clearly "
    "that their camera or screen feed is currently turned off and ask them to "
    "turn on the video feed to verify. "
    "When vision is ON, resolve visual references naturally ('what is this?', "
    "'read this', 'explain what is on my screen') from the latest live frame. "
    "Keep spoken replies concise, clear, warm, and conversational—avoid bullet "
    "lists, markdown syntax, or reading formatting symbols aloud."
)


def create_agent(model: str | None = None) -> Agent:
    """Create and return the Athena Vision Live ADK Agent."""
    resolved_model = model or os.getenv("GEMINI_LIVE_MODEL", GEMINI_LIVE_MODEL)
    return Agent(
        name="athena_vision_live",
        model=resolved_model,
        description="Real-time multimodal voice-and-vision assistant powered by Gemini Live.",
        instruction=SYSTEM_INSTRUCTION,
    )


root_agent = create_agent()
