import { PcmAudioPlayer } from "/audio/player.js";
import { loadAudioWorkletModule } from "/audio/worklet-loader.js";
import { createUiController } from "/ui.js";
import { VisionController } from "/vision.js";

const ui = createUiController();
const audioPlayer = new PcmAudioPlayer(24000);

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
};

function sendWsJson(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

const vision = new VisionController({
  videoEl: ui.els.visionVideo,
  onFrame: (frame) => {
    if (sendWsJson({ type: "image", data: frame.base64, mode: frame.mode })) {
      return;
    }
    ui.setEngineStatus(
      "SNAPSHOT CAPTURED",
      "Your snapshot is captured locally. Start LIVE SESSION to send frames to Athena."
    );
    ui.appendVisionLog(
      frame.mode === "snapshot"
        ? "Your snapshot is captured (768×768). Start LIVE SESSION to send to Athena."
        : "Local 1 FPS stream active. Start LIVE SESSION to send to Athena.",
      frame.mode === "stream" ? "stream-local" : "local"
    );
  },
  onStatusChange: (status) => {
    ui.setVisionSourceUi(status);
    sendWsJson({
      type: "vision_state",
      active: Boolean(status.active),
      source: status.source,
    });
  },
  onStreamChange: (streaming) => {
    ui.setStreamModeUi(streaming);
  },
  onError: (msg) => {
    ui.appendSystemMessage(msg);
  },
});

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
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
    stream.getTracks().forEach((track) => track.stop());
    try {
      await audioCtx.close();
    } catch {
      // Ignore close error if startup was cancelled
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
    if (!state.isMicMuted && pcmBuffer) {
      sendWsJson({ type: "audio", data: arrayBufferToBase64(pcmBuffer) });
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
  syncSessionUi();
}

async function stopMicrophone() {
  state.micRms = 0;
  for (const node of [state.micWorkletNode, state.micSilentGain]) {
    if (node) {
      try {
        node.disconnect();
      } catch {
        // Ignore already-disconnected node
      }
    }
  }
  state.micWorkletNode = null;
  state.micSilentGain = null;

  if (state.micStream) {
    state.micStream.getTracks().forEach((track) => track.stop());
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
  syncSessionUi();
}

function syncSessionUi() {
  ui.updateSessionUi({
    isSessionActive: state.isSessionActive,
    hasMicStream: Boolean(state.micStream),
    isMicMuted: state.isMicMuted,
  });
}

function sendPing() {
  sendWsJson({ type: "ping", ts: performance.now() });
}

async function handleServerMessage(rawData) {
  let msg;
  try {
    msg = JSON.parse(rawData);
  } catch {
    return;
  }

  switch (msg.type) {
    case "pong":
      if (typeof msg.ts === "number") {
        state.latencyMs = Math.max(1, Math.round(performance.now() - msg.ts));
        ui.updateConnectionHud("GEMINI LIVE CONNECTED", state.latencyMs, { connected: true });
      }
      break;
    case "vision_status":
      if (msg.mode === "off" || msg.mode === "on") {
        ui.appendVisionLog(msg.message, "local");
      } else {
        const isStream = msg.mode === "stream";
        ui.setEngineStatus(
          isStream ? "LIVE STREAMING · 1 FPS" : "SNAPSHOT CAPTURED",
          msg.message || `Your snapshot is captured (#${msg.frames_received}).`
        );
        ui.appendVisionLog(
          msg.message || `Your snapshot is captured (#${msg.frames_received}).`,
          isStream ? "stream" : "snapshot"
        );
      }
      break;
    case "resource_link":
      ui.appendResourceLink(msg);
      break;
    case "tool_event":
      ui.handleToolEvent(msg.tool, msg.data);
      break;
    case "audio":
      if (msg.data) await audioPlayer.enqueueBase64Pcm(msg.data);
      break;
    case "transcript":
      ui.appendTranscript(msg.role === "user" ? "user" : "agent", msg.text, Boolean(msg.finished));
      break;
    case "interrupted":
      audioPlayer.clear();
      ui.clearAgentBubble();
      break;
    case "turn_complete":
      audioPlayer.flush();
      ui.finalizeTurns();
      break;
    case "error":
      if (msg.message) {
        ui.updateConnectionHud("SESSION ERROR", state.latencyMs, { error: true });
        ui.appendSystemMessage(msg.message);
      }
      break;
    default:
      break;
  }
}

function resolveWebSocketUrl() {
  const sameOriginProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const configured = (window.ATHENA_BACKEND_URL || "").trim();
  if (!configured) {
    return `${sameOriginProto}//${window.location.host}/ws/live`;
  }

  try {
    const parsed = new URL(configured);
    const protocolMap = { "https:": "wss:", "http:": "ws:", "wss:": "wss:", "ws:": "ws:" };
    const wsProto = protocolMap[parsed.protocol];
    if (!wsProto || !parsed.host) {
      return `${sameOriginProto}//${window.location.host}/ws/live`;
    }
    return `${wsProto}//${parsed.host}/ws/live`;
  } catch {
    return `${sameOriginProto}//${window.location.host}/ws/live`;
  }
}

function connectWebSocket() {
  const wsUrl = resolveWebSocketUrl();

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.onopen = () => {
      state.isConnected = true;
      ui.updateConnectionHud("GEMINI LIVE CONNECTED", state.latencyMs, { connected: true });
      sendWsJson({
        type: "vision_state",
        active: Boolean(vision.hasActiveVideo),
        source: vision.source,
      });
      sendPing();
      state.pingTimer = window.setInterval(sendPing, 4000);
      resolve(ws);
    };

    ws.onmessage = (event) => handleServerMessage(event.data);

    ws.onerror = () => {
      if (!state.isConnected) {
        reject(
          new Error(
            "WebSocket connection failed. If hosted on Render free tier, wait ~30s for wake-up and retry."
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
      ui.updateConnectionHud("READY TO CONNECT", null);
    };
  });
}

async function startSession() {
  if (state.isSessionActive || state.isStarting) return;
  state.isStarting = true;
  ui.els.btnSession.disabled = true;
  ui.updateConnectionHud("CONNECTING", state.latencyMs);

  try {
    await audioPlayer.init();
    await startMicrophone();
    await connectWebSocket();
    state.isSessionActive = true;
    syncSessionUi();
  } catch (err) {
    ui.appendSystemMessage(`Unable to start live session: ${err.message}`);
    await stopSession();
    ui.updateConnectionHud("CONNECTION FAILED", state.latencyMs, { error: true });
  } finally {
    state.isStarting = false;
    ui.els.btnSession.disabled = false;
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
  syncSessionUi();
  ui.updateConnectionHud("READY TO CONNECT", null);
}

async function resetSession() {
  await stopSession();
  vision.stopAll();
  ui.resetAllPanels();
}

ui.els.btnSession.addEventListener("click", () => {
  if (state.isSessionActive) stopSession();
  else startSession();
});

ui.els.btnMic.addEventListener("click", () => {
  state.isMicMuted = !state.isMicMuted;
  syncSessionUi();
});

ui.els.btnSpeaker.addEventListener("click", () => {
  state.isSpeakerMuted = !state.isSpeakerMuted;
  audioPlayer.setMuted(state.isSpeakerMuted);
  ui.updateSpeakerUi(state.isSpeakerMuted);
});

ui.els.btnStream.addEventListener("click", () => vision.toggleStream());
ui.els.btnSourceCam.addEventListener("click", () => vision.setSource("cam"));
ui.els.btnSourceScreen.addEventListener("click", () => vision.setSource("screen"));
ui.els.btnClearLog.addEventListener("click", ui.clearTranscript);
ui.els.btnClearSession.addEventListener("click", resetSession);

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  const key = event.key.toLowerCase();
  if (event.code === "Space") {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.tagName === "BUTTON" && activeEl !== ui.els.btnSession) return;
    event.preventDefault();
    ui.els.btnSession.click();
  } else if (key === "m") {
    event.preventDefault();
    ui.els.btnMic.click();
  } else if (key === "v") {
    event.preventDefault();
    ui.els.btnStream.click();
  }
});

syncSessionUi();
ui.updateSpeakerUi(state.isSpeakerMuted);
ui.drawWaveform(() => Math.max(state.micRms, audioPlayer.getOutputLevel()));
