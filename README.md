# Athena Vision Live

Real-time multimodal voice-and-vision AI web application built for **PromptWars Challenge 3: Human-AI Interaction** (*"Redefine How Humans Interact With Technology — go beyond buttons, forms, and text boxes so people can talk to and control technology more naturally"*).

## Key Capabilities & Challenge 3 Alignment

- **Zero Text-Input Boxes**: No `<input type="text">` or `<textarea>` elements anywhere in the UI. Users interact purely through natural duplex voice and live camera or screen-share vision.
- **Full-Duplex Voice + Gapless Playback & Barge-In**: Captures 16 kHz mono PCM microphone audio via an `AudioWorklet` (`14 ms` / `224`-sample chunks), streams it over WebSockets into Google ADK's `LiveRequestQueue`, and plays back 24 kHz PCM responses through a continuous `AudioWorklet` ring buffer with instant queue flushing on barge-in (`interrupted`).
- **Live Vision Grounding + Camera-Off Safety**: Encodes camera (`getUserMedia`, mirrored) or screen share (`getDisplayMedia`, unmirrored) frames onto an offscreen `768x768` JPEG canvas at a capped 1 FPS (`1000 ms`). Enforces `vision_state` gating on the backend and sends non-turn-completing context updates so Athena only sees while video is ON and never hallucinates earlier frames when video is OFF.
- **Multipurpose Assistant Tools**:
  - `gcp_assistant` — Google Cloud Platform documentation, pricing, live public service status (`status.cloud.google.com`), and `gcloud` CLI guidance.
  - `learning_assistant` — Interactive explanations, topic breakdowns, quizzes, answer checking, and session progress tracking.
  - `send_resource_link` — Sends validated clickable `http://`/`https://` links and reference materials directly to **RESOURCES & LINKS** in the Visual Canvas and **CONVERSATIONAL LOG**.
- **Tactical 3-Panel HUD**: **CONVERSATIONAL LOG** (live input/output transcriptions + resource links), **USER VISION FEED** (live video, audio waveform, and 4-button dock), and **VISUAL CANVAS** (Athena Visual Engine status, Resources & Links, and Capture Log without echoing user images).

## Project Structure

```text
vision-live-agent/
├── backend/
│   ├── main.py                    # FastAPI app, /ws/live WebSocket, GET/HEAD /health, security headers, static serving
│   ├── agent.py                   # Google ADK Agent (Gemini Live model, instructions & tool wiring)
│   ├── streaming.py               # Bidirectional WebSocket session orchestration & vision_state gating
│   ├── protocol.py                # Payload validation, Blob creation, RunConfig & ADK event serialization
│   ├── tools.py                   # gcp_assistant, learning_assistant, send_resource_link tools
│   ├── requirements.txt           # fastapi, uvicorn[standard], google-adk, python-dotenv, pytest, httpx
│   └── .env.example               # GOOGLE_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GEMINI_LIVE_MODEL
├── frontend/
│   ├── index.html                 # Semantic 3-panel tactical UI with skip-link, h1->h2->h3 & ARIA live regions
│   ├── styles.css                 # High-contrast dark + neon-lime (#A3E635 / #84CC16) theme + focus rings
│   ├── config.js                  # Runtime backend URL config (same-origin on Render/local; Render URL on Vercel)
│   ├── ui.js                      # HUD, transcript, resource link, capture log & waveform UI controller
│   ├── app.js                     # Same-origin WebSocket lifecycle, mic capture & keyboard shortcuts
│   ├── vision.js                  # Camera/Screen -> 768x768 canvas -> JPEG (1 FPS stream + clean shutdown)
│   └── audio/
│       ├── worklet-loader.js      # Shared AudioWorklet module loader with Blob URL fallback
│       ├── mic-processor.js       # AudioWorklet: 16 kHz mono PCM microphone capture (14 ms chunks)
│       ├── playback-processor.js  # AudioWorklet: continuous 24 kHz PCM ring-buffer playback
│       └── player.js              # Web Audio API controller with barge-in clear() & turn-end flush()
├── tests/
│   ├── test_api.py                # Offline tests for /health, security headers, accessibility, static & WebSocket
│   ├── test_streaming.py          # Offline tests for JPEG/audio validation, Blob creation & ADK event serialization
│   └── test_tools.py              # Offline tests for gcp_assistant, learning_assistant & send_resource_link
├── Dockerfile                     # Single-stage Python 3.12-slim image serving backend + frontend on PORT=8080
├── render.yaml                    # Render Web Service Blueprint (backend + optional single-origin UI)
├── vercel.json                    # Vercel static frontend config with ATHENA_BACKEND_URL build injection
├── .gitignore                     # Excludes .env, .venv, __pycache__, .pytest_cache, .DS_Store
└── README.md                      # Setup, capabilities, accessibility, testing & deployment guide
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

- **Semantic Landmarks & Headings**: Skip link (`#btn-session`), `<header>` (`<h1>`), `<aside>` (Conversational Log, `<h2>`), `<main>` (User Vision Feed), and `<aside>` (Visual Canvas, `<h2>` / `<h3>`).
- **Screen Reader Support**: Descriptive `aria-label`, `aria-pressed`, and `aria-keyshortcuts` attributes on all interactive controls, plus `aria-live="polite"` on the transcript, resources, capture log, and latency HUD.
- **High-Contrast Focus Rings & Reduced Motion**: WCAG AA+ contrast on dark surfaces with visible `:focus-visible` neon-lime (`#A3E635`) outlines and `@media (prefers-reduced-motion: reduce)` support.
- **Keyboard Shortcuts**:
  - `Space` — Start / Stop Live Session
  - `M` — Mute / Unmute Microphone
  - `V` — Toggle Camera / Screen 1 FPS Video Stream

## Offline Tests

All unit and API tests run completely offline without requiring a `GOOGLE_API_KEY`:

```bash
pytest -v
```

## Render Deployment (Single-Origin Full Stack)

Deploy both the FastAPI/ADK backend and `frontend/` UI together from one Render Web Service using [render.yaml](render.yaml):

1. In Render, click **New + → Blueprint** (or **New + → Web Service**) and connect this repository on the `main` branch.
2. Render automatically uses:
   - **Build Command:** `pip install -r backend/requirements.txt`
   - **Start Command:** `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/health` (supports `GET` and `HEAD`)
3. Set `GOOGLE_API_KEY` in Render **Environment Variables** (`GOOGLE_GENAI_USE_VERTEXAI=FALSE`, `GEMINI_LIVE_MODEL=gemini-4-live`).
4. Open `https://<your-service>.onrender.com` — microphone, camera/screen capture, and same-origin `wss://.../ws/live` work over Render's HTTPS URL.

## Split Deployment: Vercel (Frontend) + Render (Backend)

1. Deploy the backend on Render (above) and note your Render URL (defaulted in [config.js](frontend/config.js) to `https://athena-vision-live-backend.onrender.com`).
2. Import this repository into Vercel (Framework Preset: **Other**; [vercel.json](vercel.json) sets `outputDirectory: "frontend"`).
3. *(Optional)* Set `ATHENA_BACKEND_URL` in Vercel **Environment Variables** if you use a different Render service URL.
4. *(Optional)* Set `ALLOWED_ORIGINS=https://<your-app>.vercel.app` in Render **Environment Variables** if you want CORS enabled for `/health`.

## Cloud Run Deployment

Build and run the container locally or deploy directly to Google Cloud Run:

```bash
docker build -t athena-vision-live .
docker run --rm -p 8080:8080 -e GOOGLE_API_KEY=your_key_here athena-vision-live
```
