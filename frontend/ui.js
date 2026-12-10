/**
 * Tactical HUD, transcript, resource link, capture log, and waveform renderer.
 */

function formatTimestamp(date = new Date()) {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function isSafeHttpUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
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

function createExternalAnchor(className, url, label) {
  const anchor = document.createElement("a");
  anchor.className = className;
  anchor.href = url.trim();
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.textContent = label;
  return anchor;
}

function clearPanelList(container, itemSelector, emptyEl, countEl, zeroLabel) {
  container.querySelectorAll(itemSelector).forEach((node) => node.remove());
  emptyEl.classList.remove("is-hidden");
  countEl.textContent = zeroLabel;
}

export function createUiController() {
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

  const counts = { messages: 0, visionLogs: 0, resources: 0 };
  const activeBubbles = { user: null, agent: null };
  let activeStreamLogItem = null;

  function updateMessageCount() {
    els.messageCount.textContent = `${counts.messages} ${counts.messages === 1 ? "message" : "messages"}`;
  }

  function updateConnectionHud(statusText, latencyMs, { connected = false, error = false } = {}) {
    els.connectionPill.classList.toggle("is-connected", connected);
    els.connectionPill.classList.toggle("is-error", error);
    const latencyLabel = latencyMs !== null ? `${latencyMs} ms` : "-- ms";
    els.connectionText.textContent = `${statusText} · ${latencyLabel}`;
  }

  function updateMicUi({ isSessionActive, hasMicStream, isMicMuted }) {
    const micLive = isSessionActive && hasMicStream && !isMicMuted;
    els.micBadge.classList.toggle("is-live", micLive);
    els.micBadgeText.textContent = isSessionActive
      ? isMicMuted
        ? "MICROPHONE MUTED"
        : "MICROPHONE LIVE"
      : "MICROPHONE OFFLINE";

    els.btnMic.setAttribute("aria-pressed", String(isMicMuted));
    els.btnMic.classList.toggle("is-muted", isMicMuted);
    els.iconMicOn.classList.toggle("is-hidden", isMicMuted);
    els.iconMicOff.classList.toggle("is-hidden", !isMicMuted);
  }

  function updateSpeakerUi(isSpeakerMuted) {
    els.btnSpeaker.setAttribute("aria-pressed", String(isSpeakerMuted));
    els.btnSpeaker.classList.toggle("is-muted", isSpeakerMuted);
    els.iconSpeakerOn.classList.toggle("is-hidden", isSpeakerMuted);
    els.iconSpeakerOff.classList.toggle("is-hidden", !isSpeakerMuted);
  }

  function updateSessionUi(sessionState) {
    els.btnSession.setAttribute("aria-pressed", String(sessionState.isSessionActive));
    els.btnSession.classList.toggle("is-active", sessionState.isSessionActive);
    els.btnSessionLabel.textContent = sessionState.isSessionActive ? "END SESSION" : "LIVE SESSION";
    updateMicUi(sessionState);
  }

  function appendSystemMessage(text) {
    els.transcriptEmpty.classList.add("is-hidden");
    els.transcriptLog.appendChild(createBubbleElement("system", "System", text));
    counts.messages += 1;
    updateMessageCount();
    els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;
  }

  function appendTranscript(role, text, finished = false) {
    if (!text) return;
    els.transcriptEmpty.classList.add("is-hidden");

    const otherRole = role === "user" ? "agent" : "user";
    activeBubbles[otherRole] = null;

    let active = activeBubbles[role];
    if (!active) {
      const label = role === "user" ? "You" : "Athena";
      const bubbleEl = createBubbleElement(role, label, text);
      els.transcriptLog.appendChild(bubbleEl);
      counts.messages += 1;
      updateMessageCount();
      active = { textEl: bubbleEl.querySelector(".bubble-text"), content: text };
      activeBubbles[role] = active;
    } else {
      active.content = text.startsWith(active.content) ? text : active.content + text;
      active.textEl.textContent = active.content;
    }

    if (role === "agent") {
      els.engineInsight.textContent = active.content;
    }
    if (finished) {
      activeBubbles[role] = null;
    }
    els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;
  }

  function finalizeTurns() {
    activeBubbles.user = null;
    activeBubbles.agent = null;
  }

  function clearAgentBubble() {
    activeBubbles.agent = null;
  }

  function clearTranscript() {
    finalizeTurns();
    counts.messages = 0;
    clearPanelList(
      els.transcriptLog,
      ".transcript-bubble",
      els.transcriptEmpty,
      els.messageCount,
      "0 messages"
    );
  }

  function appendVisionLog(text, kind = "snapshot") {
    els.visionLogEmpty.classList.add("is-hidden");
    const isStream = kind === "stream" || kind === "stream-local";
    const isLocal = kind === "local" || kind === "stream-local";
    const badgeLabel = kind === "stream" ? "1 FPS" : isLocal ? "LOCAL" : "SNAPSHOT";

    if (isStream && activeStreamLogItem) {
      activeStreamLogItem.classList.toggle("is-local", isLocal);
      activeStreamLogItem.querySelector(".vision-log-badge").textContent = badgeLabel;
      activeStreamLogItem.querySelector(".vision-log-time").textContent = formatTimestamp();
      activeStreamLogItem.querySelector(".vision-log-text").textContent = text;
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

    counts.visionLogs += 1;
    els.visionLogCount.textContent = `${counts.visionLogs} captured`;
    activeStreamLogItem = isStream ? item : null;

    const items = els.visionLogList.querySelectorAll(".vision-log-item");
    if (items.length > 50) items[0].remove();
    els.visionLogList.scrollTop = els.visionLogList.scrollHeight;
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
    item.appendChild(meta);
    item.appendChild(createExternalAnchor("resource-link", url, `${title || url} ↗`));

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
    counts.resources += 1;
    els.resourceCount.textContent = `${counts.resources} ${counts.resources === 1 ? "link" : "links"}`;
    els.resourceList.scrollTop = els.resourceList.scrollHeight;

    els.transcriptEmpty.classList.add("is-hidden");
    const bubble = createBubbleElement("agent", "Athena · Resource", description || title || url);
    bubble.appendChild(createExternalAnchor("chat-resource-link", url, `${title || url} ↗`));
    els.transcriptLog.appendChild(bubble);
    counts.messages += 1;
    updateMessageCount();
    els.transcriptLog.scrollTop = els.transcriptLog.scrollHeight;

    setEngineStatus("RESOURCE PINNED", `Pinned "${title || url}" in Visual Canvas and Conversational Log.`);
  }

  function handleToolEvent(tool, data) {
    if (!data || typeof data !== "object") return;
    if (tool === "gcp_assistant") {
      setEngineStatus(
        `GCP · ${String(data.service || "CLOUD").toUpperCase()}`,
        data.summary || "Checked Google Cloud Platform reference."
      );
    } else if (tool === "learning_assistant") {
      const progress = data.progress || {};
      const studied = Array.isArray(progress.topics_studied) ? progress.topics_studied.length : 0;
      setEngineStatus(
        `LEARNING · ${String(data.mode || "STUDY").toUpperCase()}`,
        `Topic: ${data.topic || "General"} (${studied} topics studied · ${progress.quizzes_started || 0} quizzes).`
      );
    }
  }

  function setEngineStatus(heading, insight) {
    els.engineStatusHeading.textContent = heading;
    if (insight !== undefined) {
      els.engineInsight.textContent = insight;
    }
  }

  function setVisionSourceUi({ active, source, label }) {
    els.visionBadge.classList.toggle("is-live", active);
    els.visionBadgeText.textContent = label;
    els.btnSourceCam.classList.toggle("is-active", source === "cam");
    els.btnSourceCam.setAttribute("aria-pressed", String(source === "cam"));
    els.btnSourceScreen.classList.toggle("is-active", source === "screen");
    els.btnSourceScreen.setAttribute("aria-pressed", String(source === "screen"));

    if (active) {
      setEngineStatus(
        source === "cam" ? "CAMERA ACTIVE · 768x768" : "SCREEN SHARE ACTIVE · 768x768"
      );
    } else {
      setEngineStatus(
        "VISION STANDBY",
        "Camera and screen feed are OFF. Athena cannot see until you turn on the video feed (V)."
      );
    }
  }

  function setStreamModeUi(streaming) {
    els.btnStream.setAttribute("aria-pressed", String(streaming));
    els.visionModePill.textContent = streaming ? "LIVE STREAM · 1 FPS" : "VISION STANDBY";
    els.visionModePill.classList.toggle("is-streaming", streaming);
    if (streaming) {
      setEngineStatus("LIVE STREAMING · 1 FPS");
    } else {
      setEngineStatus(
        "VISION STANDBY",
        "Video stream stopped. Click the video button (V) to resume camera or screen streaming."
      );
    }
  }

  function resetAllPanels() {
    clearTranscript();
    counts.visionLogs = 0;
    activeStreamLogItem = null;
    clearPanelList(
      els.visionLogList,
      ".vision-log-item",
      els.visionLogEmpty,
      els.visionLogCount,
      "0 captured"
    );
    counts.resources = 0;
    clearPanelList(
      els.resourceList,
      ".resource-item",
      els.resourceEmpty,
      els.resourceCount,
      "0 links"
    );
    setEngineStatus(
      "VISION STANDBY",
      "Session cleared. Start LIVE SESSION and speak naturally to Athena."
    );
  }

  function drawWaveform(getAmplitude) {
    const canvas = els.waveformCanvas;
    const ctx = canvas.getContext("2d");
    const { width, height } = canvas;
    const midY = height / 2;
    const phase = performance.now() * 0.006;

    ctx.clearRect(0, 0, width, height);

    const amplitude = getAmplitude();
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

    window.requestAnimationFrame(() => drawWaveform(getAmplitude));
  }

  return {
    els,
    updateConnectionHud,
    updateMicUi,
    updateSpeakerUi,
    updateSessionUi,
    appendSystemMessage,
    appendTranscript,
    finalizeTurns,
    clearAgentBubble,
    clearTranscript,
    appendVisionLog,
    appendResourceLink,
    handleToolEvent,
    setEngineStatus,
    setVisionSourceUi,
    setStreamModeUi,
    resetAllPanels,
    drawWaveform,
  };
}
