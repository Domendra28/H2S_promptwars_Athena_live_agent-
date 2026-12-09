import { PcmAudioPlayer } from "/audio/player.js";
import { VisionController } from "/vision.js";

const els = {
  connectionPill: document.getElementById("connection-pill"),
  connectionText: document.getElementById("connection-text"),
  btnClearSession: document.getElementById("btn-clear-session"),
  btnClearLog: document.getElementById("btn-clear-log"),
  transcriptLog: document.getElementById("transcript-log"),
  transcriptEmpty: document.getElementById("transcript-empty"),
  messageCount: document.getElementById("message-count"),
  micBadge: document.getElementById("mic-badge"),
  micBadgeText: document.getElementById("mic-badge-text"),
  visionBadge: document.getElementById("vision-badge"),
  visionBadgeText: document.getElementById("vision-badge-text"),
  btnSourceCam: document.getElementById("btn-source-cam"),
  btnSourceScreen: document.getElementById("btn-source-screen"),
  visionVideo: document.getElementById("vision-video"),
  waveformCanvas: document.getElementById("waveform-canvas"),
  btnSpeaker: document.getElementById("btn-speaker"),
  iconSpeakerOn: document.getElementById("icon-speaker-on"),
  iconSpeakerOff: document.getElementById("icon-speaker-off"),
  btnMic: document.getElementById("btn-mic"),
  iconMicOn: document.getElementById("icon-mic-on"),
  iconMicOff: document.getElementById("icon-mic-off"),
  btnSession: document.getElementById("btn-session"),
  btnSessionLabel: document.getElementById("btn-session-label"),
  btnStream: document.getElementById("btn-stream"),
  visionModePill: document.getElementById("vision-mode-pill"),
  engineStatusHeading: document.getElementById("engine-status-heading"),
  engineInsight: document.getElementById("engine-insight"),
  resourceList: document.getElementById("resource-list"),
  resourceEmpty: document.getElementById("resource-empty"),
  resourceCount: document.getElementById("resource-count"),
  visionLogList: document.getElementById("vision-log-list"),
  visionLogEmpty: document.getElementById("vision-log-empty"),
  visionLogCount: document.getElementById("vision-log-count"),
};

const state = {
  ws: null,
  isConnected: false,
  isStarting: false,
  isSessionActive: false,
  isMicMuted: false,
  isSpeakerMuted: false,
  latencyMs: null,
  pingTimer: null,
  micStream: null,
  micAudioCtx: null,
  micWorkletNode: null,
  micSilentGain: null,
  micRms: 0,
  messages: 0,
  visionLogs: 0,
  resources: 0,
  activeStreamLogItem: null,
  activeBubbles: {
    user: null,
    agent: null,
  },
};

const audioPlayer = new PcmAudioPlayer(24000);

const vision = new VisionController({
  videoEl: els.visionVideo,
  onFrame: (frame) => {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(
        JSON.stringify({
          type: "image",
          data: frame.base64,
          mode: frame.mode,
        })
      );
    } else {
      els.engineStatusHeading.textContent = "SNAPSHOT CAPTURED";
      els.engineInsight.textContent =
        "Your snapshot is captured locally. Start LIVE SESSION to send frames to Athena.";
      appendVisionLog(
        frame.mode === "snapshot"
          ? "Your snapshot is captured (768×768). Start LIVE SESSION to send to Athena."
          : "Local 1 FPS stream active. Start LIVE SESSION to send to Athena.",
        frame.mode === "stream" ? "stream-local" : "local"
      );
    }
  },
  onStatusChange: ({ active, source, label }) => {
    els.visionBadge.classList.toggle("is-live", active);
    els.visionBadgeText.textContent = label;
    els.btnSourceCam.classList.toggle("is-active", source === "cam");
    els.btnSourceCam.setAttribute("aria-pressed", String(source === "cam"));
    els.btnSourceScreen.classList.toggle("is-active", source === "screen");
    els.btnSourceScreen.setAttribute("aria-pressed", String(source === "screen"));

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(
        JSON.stringify({
          type: "vision_state",
          active: Boolean(active),
          source,
        })
      );
    }

    if (active) {
      els.engineStatusHeading.textContent =
        source === "cam" ? "CAMERA ACTIVE · 768x768" : "SCREEN SHARE ACTIVE · 768x768";
    } else {
      els.engineStatusHeading.textContent = "VISION STANDBY";
      els.engineInsight.textContent =
        "Camera and screen feed are OFF. Athena cannot see until you turn on the video feed (V).";
    }
  },
  onStreamChange: (streaming) => {
    els.btnStream.setAttribute("aria-pressed", String(streaming));
    els.visionModePill.textContent = streaming ? "LIVE STREAM · 1 FPS" : "VISION STANDBY";
    els.visionModePill.classList.toggle("is-streaming", streaming);
    if (streaming) {
      els.engineStatusHeading.textContent = "LIVE STREAMING · 1 FPS";
    } else {
      els.engineStatusHeading.textContent = "VISION STANDBY";
      els.engineInsight.textContent =
        "Video stream stopped. Click the video button (V) to resume camera or screen streaming.";
    }
  },
  onError: (msg) => {
    appendSystemMessage(msg);
  },
});

function formatTimestamp(date = new Date()) {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function updateConnectionHud(statusText, { connected = false, error = false } = {}) {
  els.connectionPill.classList.toggle("is-connected", connected);
  els.connectionPill.classList.toggle("is-error", error);
  const latencyLabel = state.latencyMs !== null ? `${state.latencyMs} ms` : "-- ms";
  els.connectionText.textContent = `${statusText} · ${latencyLabel}`;
}

function updateMessageCount() {
  els.messageCount.textContent = `${state.messages} ${state.messages === 1 ? "message" : "messages"}`;
}

function appendSystemMessage(text) {
  els.transcriptEmpty.classList.add("is-hidden");
  const bubble = createBubbleElement("system", "System", text);
  els.transcriptLog.appendChild(bubble);
  state.messages += 1;
  updateMessageCount();
  els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;
}

function createBubbleElement(role, displayName, text) {
  const bubble = document.createElement("article");
  bubble.className = `transcript-bubble is-${role}`;

  const meta = document.createElement("div");
  meta.className = "bubble-meta";

  const roleEl = document.createElement("span");
  roleEl.className = "bubble-role";
  roleEl.textContent = displayName;

  const timeEl = document.createElement("time");
  timeEl.className = "bubble-time";
  timeEl.textContent = formatTimestamp();

  meta.appendChild(roleEl);
  meta.appendChild(timeEl);

  const textEl = document.createElement("p");
  textEl.className = "bubble-text";
  textEl.textContent = text;

  bubble.appendChild(meta);
  bubble.appendChild(textEl);
  return bubble;
}

function appendTranscript(role, text, finished = false) {
  if (!text) return;
  els.transcriptEmpty.classList.add("is-hidden");

  // Finalize opposite speaker's open bubble when speaker switches
  const otherRole = role === "user" ? "agent" : "user";
  state.activeBubbles[otherRole] = null;

  let active = state.activeBubbles[role];
  if (!active) {
    const label = role === "user" ? "You" : "Athena";
    const bubbleEl = createBubbleElement(role, label, text);
    els.transcriptLog.appendChild(bubbleEl);
    state.messages += 1;
    updateMessageCount();
    active = { bubbleEl, textEl: bubbleEl.querySelector(".bubble-text"), content: text };
    state.activeBubbles[role] = active;
  } else {
    if (text.startsWith(active.content)) {
      active.content = text;
    } else {
      active.content += text;
    }
    active.textEl.textContent = active.content;
  }

  if (role === "agent") {
    els.engineInsight.textContent = active.content;
  }

  if (finished) {
    state.activeBubbles[role] = null;
  }

  els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;
}

function clearTranscript() {
  state.activeBubbles.user = null;
  state.activeBubbles.agent = null;
  state.messages = 0;
  updateMessageCount();

  const bubbles = els.transcriptLog.querySelectorAll(".transcript-bubble");
  bubbles.forEach((node) => node.remove());
  els.transcriptEmpty.classList.remove("is-hidden");
}

function appendVisionLog(text, kind = "snapshot") {
  els.visionLogEmpty.classList.add("is-hidden");
  const isStream = kind === "stream" || kind === "stream-local";
  const isLocal = kind === "local" || kind === "stream-local";
  const badgeLabel = kind === "stream" ? "1 FPS" : isLocal ? "LOCAL" : "SNAPSHOT";

  if (isStream && state.activeStreamLogItem) {
    state.activeStreamLogItem.classList.toggle("is-local", isLocal);
    state.activeStreamLogItem.querySelector(".vision-log-badge").textContent = badgeLabel;
    state.activeStreamLogItem.querySelector(".vision-log-time").textContent = formatTimestamp();
    state.activeStreamLogItem.querySelector(".vision-log-text").textContent = text;
    return;
  }

  const item = document.createElement("li");
  item.className = `vision-log-item${isLocal ? " is-local" : ""}`;

  const meta = document.createElement("div");
  meta.className = "vision-log-item-meta";

  const badge = document.createElement("span");
  badge.className = "vision-log-badge";
  badge.textContent = badgeLabel;

  const time = document.createElement("time");
  time.className = "vision-log-time";
  time.textContent = formatTimestamp();

  meta.appendChild(badge);
  meta.appendChild(time);

  const body = document.createElement("span");
  body.className = "vision-log-text";
  body.textContent = text;

  item.appendChild(meta);
  item.appendChild(body);
  els.visionLogList.appendChild(item);

  state.visionLogs += 1;
  els.visionLogCount.textContent = `${state.visionLogs} captured`;

  if (isStream) {
    state.activeStreamLogItem = item;
  } else {
    state.activeStreamLogItem = null;
  }

  const items = els.visionLogList.querySelectorAll(".vision-log-item");
  if (items.length > 50) {
    items[0].remove();
  }
  els.visionLogList.scrollTop = els.visionLogList.scrollHeight;
}

function clearVisionLog() {
  state.visionLogs = 0;
  state.activeStreamLogItem = null;
  els.visionLogCount.textContent = "0 captured";
  const items = els.visionLogList.querySelectorAll(".vision-log-item");
  items.forEach((node) => node.remove());
  els.visionLogEmpty.classList.remove("is-hidden");
}

function isSafeHttpUrl(url) {
  return typeof url === "string" && (url.startsWith("https://") || url.startsWith("http://"));
}

function appendResourceLink({ title, url, description = "", category = "reference" }) {
  if (!isSafeHttpUrl(url)) return;

  els.resourceEmpty.classList.add("is-hidden");
  const item = document.createElement("li");
  item.className = "resource-item";

  const meta = document.createElement("div");
  meta.className = "resource-item-meta";

  const catEl = document.createElement("span");
  catEl.className = "resource-category";
  catEl.textContent = category || "reference";

  const timeEl = document.createElement("time");
  timeEl.textContent = formatTimestamp();

  meta.appendChild(catEl);
  meta.appendChild(timeEl);

  const linkEl = document.createElement("a");
  linkEl.className = "resource-link";
  linkEl.href = url;
  linkEl.target = "_blank";
  linkEl.rel = "noopener noreferrer";
  linkEl.textContent = `${title || url} ↗`;

  item.appendChild(meta);
  item.appendChild(linkEl);

  if (description) {
    const descEl = document.createElement("p");
    descEl.className = "resource-desc";
    descEl.textContent = description;
    item.appendChild(descEl);
  }

  const urlEl = document.createElement("span");
  urlEl.className = "resource-url-preview";
  urlEl.textContent = url;
  item.appendChild(urlEl);

  els.resourceList.appendChild(item);
  state.resources += 1;
  els.resourceCount.textContent = `${state.resources} ${state.resources === 1 ? "link" : "links"}`;
  els.resourceList.scrollTop = els.resourceList.scrollHeight;

  // Also pin a clickable link card inside the Conversational Log chat
  els.transcriptEmpty.classList.add("is-hidden");
  const bubble = createBubbleElement("agent", "Athena · Resource", description || title || url);
  const chatLink = document.createElement("a");
  chatLink.className = "chat-resource-link";
  chatLink.href = url;
  chatLink.target = "_blank";
  chatLink.rel = "noopener noreferrer";
  chatLink.textContent = `${title || url} ↗`;
  bubble.appendChild(chatLink);
  els.transcriptLog.appendChild(bubble);
  state.messages += 1;
  updateMessageCount();
  els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;

  els.engineStatusHeading.textContent = "RESOURCE PINNED";
  els.engineInsight.textContent = `Pinned "${title || url}" in Visual Canvas and Conversational Log.`;
}

function clearResources() {
  state.resources = 0;
  els.resourceCount.textContent = "0 links";
  const items = els.resourceList.querySelectorAll(".resource-item");
  items.forEach((node) => node.remove());
  els.resourceEmpty.classList.remove("is-hidden");
}

function handleToolEvent(tool, data) {
  if (!data || typeof data !== "object") return;
  if (tool === "gcp_assistant") {
    els.engineStatusHeading.textContent = `GCP · ${String(data.service || "CLOUD").toUpperCase()}`;
    els.engineInsight.textContent = data.summary || "Checked Google Cloud Platform reference.";
  } else if (tool === "learning_assistant") {
    const progress = data.progress || {};
    const studied = Array.isArray(progress.topics_studied) ? progress.topics_studied.length : 0;
    els.engineStatusHeading.textContent = `LEARNING · ${String(data.mode || "STUDY").toUpperCase()}`;
    els.engineInsight.textContent = `Topic: ${data.topic || "General"} (${studied} topics studied · ${progress.quizzes_started || 0} quizzes).`;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function loadAudioWorkletModule(audioCtx, moduleUrl) {
  try {
    await audioCtx.audioWorklet.addModule(moduleUrl);
  } catch {
    const resp = await fetch(moduleUrl, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${moduleUrl} (${resp.status})`);
    }
    const code = await resp.text();
    const blobUrl = URL.createObjectURL(
      new Blob([code], { type: "application/javascript" })
    );
    try {
      await audioCtx.audioWorklet.addModule(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
}

async function startMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone capture is not supported in this browser.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  state.micStream = stream;
  state.micAudioCtx = audioCtx;

  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }
  await loadAudioWorkletModule(audioCtx, "/audio/mic-processor.js");

  if (!state.isStarting || state.micAudioCtx !== audioCtx) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      await audioCtx.close();
    } catch {
      // Ignore close error
    }
    return;
  }

  const sourceNode = audioCtx.createMediaStreamSource(stream);
  const workletNode = new AudioWorkletNode(audioCtx, "mic-pcm-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });

  workletNode.port.onmessage = (event) => {
    const { pcmBuffer, rms } = event.data || {};
    state.micRms = state.isMicMuted ? 0 : Math.min(1, (rms || 0) * 5);

    if (
      !state.isMicMuted &&
      pcmBuffer &&
      state.ws &&
      state.ws.readyState === WebSocket.OPEN
    ) {
      state.ws.send(
        JSON.stringify({
          type: "audio",
          data: arrayBufferToBase64(pcmBuffer),
        })
      );
    }
  };

  // Chromium requires an active path to destination for AudioWorkletNode.process() to pull frames.
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  sourceNode.connect(workletNode);
  workletNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  state.micWorkletNode = workletNode;
  state.micSilentGain = silentGain;
  updateMicUi();
}

async function stopMicrophone() {
  state.micRms = 0;
  if (state.micWorkletNode) {
    try {
      state.micWorkletNode.disconnect();
    } catch {
      // Ignore disconnect error
    }
    state.micWorkletNode = null;
  }
  if (state.micSilentGain) {
    try {
      state.micSilentGain.disconnect();
    } catch {
      // Ignore disconnect error
    }
    state.micSilentGain = null;
  }
  if (state.micStream) {
    for (const track of state.micStream.getTracks()) {
      track.stop();
    }
    state.micStream = null;
  }
  if (state.micAudioCtx) {
    try {
      await state.micAudioCtx.close();
    } catch {
      // Ignore close error
    }
    state.micAudioCtx = null;
  }
  updateMicUi();
}

function updateMicUi() {
  const micLive = state.isSessionActive && Boolean(state.micStream) && !state.isMicMuted;
  els.micBadge.classList.toggle("is-live", micLive);
  els.micBadgeText.textContent = state.isSessionActive
    ? state.isMicMuted
      ? "MICROPHONE MUTED"
      : "MICROPHONE LIVE"
    : "MICROPHONE OFFLINE";

  els.btnMic.setAttribute("aria-pressed", String(state.isMicMuted));
  els.btnMic.classList.toggle("is-muted", state.isMicMuted);
  els.iconMicOn.classList.toggle("is-hidden", state.isMicMuted);
  els.iconMicOff.classList.toggle("is-hidden", !state.isMicMuted);
}

function updateSpeakerUi() {
  els.btnSpeaker.setAttribute("aria-pressed", String(state.isSpeakerMuted));
  els.btnSpeaker.classList.toggle("is-muted", state.isSpeakerMuted);
  els.iconSpeakerOn.classList.toggle("is-hidden", state.isSpeakerMuted);
  els.iconSpeakerOff.classList.toggle("is-hidden", !state.isSpeakerMuted);
}

function updateSessionUi() {
  els.btnSession.setAttribute("aria-pressed", String(state.isSessionActive));
  els.btnSession.classList.toggle("is-active", state.isSessionActive);
  els.btnSessionLabel.textContent = state.isSessionActive ? "END SESSION" : "LIVE SESSION";
  updateMicUi();
}

function resolveWebSocketUrl() {
  const params = new URLSearchParams(window.location.search);
  const override = (params.get("backend") || window.ATHENA_BACKEND_URL || "").trim();

  if (!override) {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws/live`;
  }

  let normalized = override.replace(/\/+$/, "");
  if (normalized.startsWith("https://")) {
    normalized = `wss://${normalized.slice("https://".length)}`;
  } else if (normalized.startsWith("http://")) {
    normalized = `ws://${normalized.slice("http://".length)}`;
  } else if (!normalized.startsWith("wss://") && !normalized.startsWith("ws://")) {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    normalized = `${proto}//${normalized}`;
  }

  return normalized.endsWith("/ws/live") ? normalized : `${normalized}/ws/live`;
}

function connectWebSocket() {
  const wsUrl = resolveWebSocketUrl();

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.onopen = () => {
      state.isConnected = true;
      updateConnectionHud("GEMINI LIVE CONNECTED", { connected: true });
      ws.send(
        JSON.stringify({
          type: "vision_state",
          active: Boolean(vision.hasActiveVideo),
          source: vision.source,
        })
      );
      sendPing();
      state.pingTimer = window.setInterval(sendPing, 4000);
      resolve(ws);
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "pong" && typeof msg.ts === "number") {
        state.latencyMs = Math.max(1, Math.round(performance.now() - msg.ts));
        updateConnectionHud("GEMINI LIVE CONNECTED", { connected: true });
      } else if (msg.type === "vision_status") {
        if (msg.mode === "off" || msg.mode === "on") {
          appendVisionLog(msg.message, "local");
          return;
        }
        const isStream = msg.mode === "stream";
        els.engineStatusHeading.textContent = isStream
          ? "LIVE STREAMING · 1 FPS"
          : "SNAPSHOT CAPTURED";
        els.engineInsight.textContent =
          msg.message || `Your snapshot is captured (#${msg.frames_received}).`;
        appendVisionLog(
          msg.message || `Your snapshot is captured (#${msg.frames_received}).`,
          isStream ? "stream" : "snapshot"
        );
      } else if (msg.type === "resource_link") {
        appendResourceLink(msg);
      } else if (msg.type === "tool_event") {
        handleToolEvent(msg.tool, msg.data);
      } else if (msg.type === "audio" && msg.data) {
        await audioPlayer.enqueueBase64Pcm(msg.data);
      } else if (msg.type === "transcript") {
        appendTranscript(msg.role === "user" ? "user" : "agent", msg.text, Boolean(msg.finished));
      } else if (msg.type === "interrupted") {
        audioPlayer.clear();
        state.activeBubbles.agent = null;
      } else if (msg.type === "turn_complete") {
        audioPlayer.flush();
        state.activeBubbles.user = null;
        state.activeBubbles.agent = null;
      } else if (msg.type === "error" && msg.message) {
        updateConnectionHud("SESSION ERROR", { error: true });
        appendSystemMessage(msg.message);
      }
    };

    ws.onerror = () => {
      if (!state.isConnected) {
        reject(
          new Error(
            `WebSocket connection to ${wsUrl} failed. If hosted on Render free tier, wait ~30s for wake-up and retry.`
          )
        );
      }
    };

    ws.onclose = () => {
      if (state.pingTimer !== null) {
        window.clearInterval(state.pingTimer);
        state.pingTimer = null;
      }
      state.isConnected = false;
      state.latencyMs = null;
      if (state.isSessionActive) {
        stopSession({ fromClose: true });
      }
      updateConnectionHud("READY TO CONNECT");
    };
  });
}

function sendPing() {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: "ping", ts: performance.now() }));
  }
}

async function startSession() {
  if (state.isSessionActive || state.isStarting) return;
  state.isStarting = true;
  els.btnSession.disabled = true;
  updateConnectionHud("CONNECTING");

  try {
    await audioPlayer.init();
    await startMicrophone();
    await connectWebSocket();
    state.isSessionActive = true;
    updateSessionUi();
  } catch (err) {
    appendSystemMessage(`Unable to start live session: ${err.message}`);
    await stopSession();
    updateConnectionHud("CONNECTION FAILED", { error: true });
  } finally {
    state.isStarting = false;
    els.btnSession.disabled = false;
  }
}

async function stopSession({ fromClose = false } = {}) {
  state.isSessionActive = false;
  vision.stopStream();
  await stopMicrophone();
  audioPlayer.clear();

  if (state.pingTimer !== null) {
    window.clearInterval(state.pingTimer);
    state.pingTimer = null;
  }

  if (!fromClose && state.ws) {
    try {
      state.ws.close(1000, "Session ended by user");
    } catch {
      // Ignore close error
    }
  }
  state.ws = null;
  state.isConnected = false;
  state.latencyMs = null;
  updateSessionUi();
  updateConnectionHud("READY TO CONNECT");
}

async function resetSession() {
  await stopSession();
  vision.stopAll();
  clearTranscript();
  clearVisionLog();
  clearResources();
  els.engineStatusHeading.textContent = "VISION STANDBY";
  els.engineInsight.textContent =
    "Session cleared. Start LIVE SESSION and speak naturally to Athena.";
}

/* Live neon-lime waveform renderer */
function drawWaveform() {
  const canvas = els.waveformCanvas;
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const midY = height / 2;
  const phase = performance.now() * 0.006;

  ctx.clearRect(0, 0, width, height);

  const outputLevel = audioPlayer.getOutputLevel();
  const amplitude = Math.max(state.micRms, outputLevel);

  ctx.beginPath();
  ctx.lineWidth = amplitude > 0.03 ? 2.4 : 1.5;
  ctx.strokeStyle = amplitude > 0.03 ? "#a3e635" : "rgba(226, 232, 240, 0.55)";

  const segments = 64;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const x = t * width;
    const envelope = Math.sin(t * Math.PI);
    const wave =
      Math.sin(t * 18 + phase) * 0.6 +
      Math.sin(t * 31 - phase * 1.4) * 0.4;
    const y = midY + wave * envelope * amplitude * (height * 0.42);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  window.requestAnimationFrame(drawWaveform);
}

/* Event Bindings */
els.btnSession.addEventListener("click", () => {
  if (state.isSessionActive) {
    stopSession();
  } else {
    startSession();
  }
});

els.btnMic.addEventListener("click", () => {
  state.isMicMuted = !state.isMicMuted;
  updateMicUi();
});

els.btnSpeaker.addEventListener("click", () => {
  state.isSpeakerMuted = !state.isSpeakerMuted;
  audioPlayer.setMuted(state.isSpeakerMuted);
  updateSpeakerUi();
});

els.btnStream.addEventListener("click", () => {
  vision.toggleStream();
});

els.btnSourceCam.addEventListener("click", () => {
  vision.setSource("cam");
});

els.btnSourceScreen.addEventListener("click", () => {
  vision.setSource("screen");
});

els.btnClearLog.addEventListener("click", clearTranscript);
els.btnClearSession.addEventListener("click", resetSession);

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  const key = event.key.toLowerCase();
  if (event.code === "Space") {
    const activeEl = document.activeElement;
    const isOtherButtonFocused =
      activeEl && activeEl.tagName === "BUTTON" && activeEl !== els.btnSession;
    if (isOtherButtonFocused) return;
    event.preventDefault();
    els.btnSession.click();
  } else if (key === "m") {
    event.preventDefault();
    els.btnMic.click();
  } else if (key === "v") {
    event.preventDefault();
    els.btnStream.click();
  }
});

updateSessionUi();
updateSpeakerUi();
updateMessageCount();
window.requestAnimationFrame(drawWaveform);
