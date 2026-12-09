# Athena Vision Live

Real-time multimodal voice-and-vision AI web application built for **PromptWars Challenge 3: Human-AI Interaction** (*"Redefine How Humans Interact With Technology — go beyond buttons, forms, and text boxes so people can talk to and control technology more naturally"*).

## Challenge 3 Alignment

- **Zero Text-Input Boxes**: There are no `<input type="text">` or `<textarea>` elements anywhere in the interface. Users interact purely through natural duplex voice and live camera or screen-share vision.
- **Full-Duplex Voice + Barge-In**: Captures 16 kHz mono PCM microphone audio via an `AudioWorklet`, streams it over WebSockets into Google ADK's `LiveRequestQueue`, and plays back 24 kHz PCM responses with immediate queue flushing whenever the user interrupts (`interrupted`).
- **Live Vision Grounding**: Encodes camera (`getUserMedia`) or screen share (`getDisplayMedia`) frames onto an offscreen `768x768` JPEG canvas—supporting both on-demand snapshots and a capped 1 FPS (`1000 ms`) live stream.
- **Tactical 3-Panel HUD**: Conversational Log (live input/output transcriptions), User Vision Feed (mirrored cam / unmirrored screen + live audio waveform), and Visual Canvas (backend-confirmed vision status and insights without displaying user snapshots).

## Project Structure

```text
vision-live-agent/
├── backend/
│   ├── main.py              # FastAPI app, /ws/live WebSocket route, /health, static serving
│   ├── agent.py             # Google ADK Agent definition (Gemini Live model + vision-aware prompt)
│   ├── streaming.py         # RunConfig, LiveRequestQueue, upstream/downstream async loops & validation
│   ├── requirements.txt     # fastapi, uvicorn[standard], google-adk, python-dotenv, pytest, httpx
│   └── .env.example         # GOOGLE_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GEMINI_LIVE_MODEL
├── frontend/
│   ├── index.html           # Semantic 3-panel tactical UI with ARIA labels & live regions
│   ├── styles.css           # High-contrast dark + neon-lime (#A3E635 / #84CC16) theme + focus rings
│   ├── app.js               # WebSocket lifecycle, HUD latency/status, log, canvas & keyboard shortcuts
│   ├── vision.js            # Camera/Screen -> 768x768 canvas -> JPEG (Snapshot + 1 FPS stream)
│   └── audio/
│       ├── mic-processor.js # AudioWorklet: 16 kHz mono PCM microphone capture
│       └── player.js        # Web Audio API: 24 kHz PCM playback with barge-in queue flush
├── tests/
│   ├── test_api.py          # Offline pytest tests for /health, index.html serving, and WebSocket handshake
│   └── test_streaming.py    # Offline pytest tests for JPEG payload validation, byte limits, and Blob creation
├── Dockerfile               # Single-stage Python 3.12-slim image serving backend + frontend on PORT=8080
├── .gitignore               # Excludes .env, .venv, __pycache__, .pytest_cache, .DS_Store
└── README.md                # Challenge 3 alignment, setup, accessibility, and test instructions
```

## Local Setup

1. Create and activate a virtual environment (Python 3.12+ recommended):

   ```bash
   python -m venv .venv
   # Windows PowerShell:
   .venv\Scripts\Activate.ps1
   # macOS / Linux:
   source .venv/bin/activate
   ```

2. Install dependencies:

   ```bash
   pip install -r backend/requirements.txt
   ```

3. Configure environment variables:

   ```bash
   cp backend/.env.example backend/.env
   # Edit backend/.env and set GOOGLE_API_KEY=<your_gemini_api_key>
   ```

4. Run the server:

   ```bash
   uvicorn backend.main:app --host 0.0.0.0 --port 8080 --reload
   ```

   Open `http://localhost:8080` in Chrome or Edge (microphone and camera/screen capture require `localhost` or HTTPS).

## Accessibility & Keyboard Shortcuts

- **Semantic Landmarks**: `<header>`, `<aside>` (Conversational Log), `<main>` (User Vision Feed), and `<aside>` (Visual Canvas).
- **Screen Reader Support**: Descriptive `aria-label`, `aria-pressed`, and `aria-keyshortcuts` attributes on all interactive controls, plus `aria-live="polite"` on the live transcript and connection latency HUD.
- **High-Contrast Focus Rings**: WCAG AA+ contrast on dark surfaces with visible `:focus-visible` neon-lime (`#A3E635`) outlines.
- **Keyboard Shortcuts**:
  - `Space` — Start / Stop Live Session
  - `M` — Mute / Unmute Microphone
  - `V` — Toggle Camera / Screen 1 FPS Video Stream

## Offline Tests

All unit and API tests run completely offline without requiring a `GOOGLE_API_KEY`:

```bash
pytest -v
```

## Cloud Run Deployment

Build and run the container locally or deploy directly to Google Cloud Run:

```bash
docker build -t athena-vision-live .
docker run --rm -p 8080:8080 -e GOOGLE_API_KEY=your_key_here athena-vision-live
```

## Split Deployment: Vercel (Frontend) + Render (Backend)

1. **Deploy Backend on Render** using [render.yaml](render.yaml):
   - Create a Web Service from this repo (or Blueprint deploy), set `GOOGLE_API_KEY` in Render environment variables, and verify `/health` returns `{"status": "ok"}`.
2. **Deploy Frontend on Vercel** using [vercel.json](vercel.json):
   - Import the same repo into Vercel (Framework Preset: **Other**, `outputDirectory` is `"frontend"` in `vercel.json`).
   - Set Vercel environment variable `ATHENA_BACKEND_URL` to your Render URL (for example `https://athena-vision-live-backend.onrender.com`); the build command writes it into `frontend/config.js`.
   - Locally or on single-origin hosting, `ATHENA_BACKEND_URL` defaults to `""` and connects to the current host.

