"""Google ADK Agent definition for Athena Vision Live."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from google.adk.agents import Agent

from backend.tools import gcp_assistant, learning_assistant, send_resource_link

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
    "You are Athena, a multipurpose real-time voice-and-vision AI assistant. "
    "You can: "
    "(1) have natural general conversations and answer everyday questions; "
    "(2) help with Google Cloud Platform (GCP) questions using the gcp_assistant "
    "tool for documentation, pricing, service status, or account-specific guidance; "
    "(3) act as a learning assistant using the learning_assistant tool to explain "
    "concepts, break down complex topics, quiz the user, check their answers, and "
    "track session learning progress; "
    "(4) resolve live camera or screen-share visual questions; and "
    "(5) send clickable links, documentation URLs, and reference materials to the "
    "Visual Canvas and chat using the send_resource_link tool whenever sharing URLs. "
    "Pay strict attention to [SYSTEM VISION STATE] updates: you can ONLY see "
    "when the latest vision state is ON and fresh frames are arriving. "
    "If [SYSTEM VISION STATE] says the camera or screen feed is OFF, or if no "
    "fresh frames have arrived since the feed was turned on, NEVER describe, "
    "guess, or reuse earlier video frames from memory—tell the user clearly "
    "that their camera or screen feed is currently turned off and ask them to "
    "turn on the video feed to verify. "
    "Keep spoken replies concise, clear, warm, and conversational—avoid reading "
    "URLs or markdown symbols aloud when you have sent them via send_resource_link."
)


def create_agent(model: str | None = None) -> Agent:
    """Create and return the Athena Vision Live ADK Agent."""
    resolved_model = model or os.getenv("GEMINI_LIVE_MODEL", GEMINI_LIVE_MODEL)
    return Agent(
        name="athena_vision_live",
        model=resolved_model,
        description="Real-time multipurpose voice-and-vision assistant powered by Gemini Live.",
        instruction=SYSTEM_INSTRUCTION,
        tools=[gcp_assistant, learning_assistant, send_resource_link],
    )


root_agent = create_agent()
