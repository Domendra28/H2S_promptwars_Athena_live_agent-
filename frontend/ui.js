/**
 * Tactical HUD, transcript, resource link, capture log, and waveform controller.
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

export class TacticalUi {
  constructor() {
    this.els = {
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
    this.counts = { messages: 0, visionLogs: 0, resources: 0 };
    this.activeBubbles = { user: null, agent: null };
    this.activeStreamLogItem = null;
  }

  updateMessageCount() {
    const n = this.counts.messages;
    this.els.messageCount.textContent = `${n} ${n === 1 ? "message" : "messages"}`;
  }

  updateConnectionHud(statusText, latencyMs, { connected = false, error = false } = {}) {
    this.els.connectionPill.classList.toggle("is-connected", connected);
    this.els.connectionPill.classList.toggle("is-error", error);
    const latencyLabel = latencyMs !== null ? `${latencyMs} ms` : "-- ms";
    this.els.connectionText.textContent = `${statusText} · ${latencyLabel}`;
  }

  updateMicUi({ isSessionActive, hasMicStream, isMicMuted }) {
    const micLive = isSessionActive && hasMicStream && !isMicMuted;
    this.els.micBadge.classList.toggle("is-live", micLive);
    let label = "MICROPHONE OFFLINE";
    if (isSessionActive) {
      label = isMicMuted ? "MICROPHONE MUTED" : "MICROPHONE LIVE";
    }
    this.els.micBadgeText.textContent = label;
    this.els.btnMic.setAttribute("aria-pressed", String(isMicMuted));
    this.els.btnMic.classList.toggle("is-muted", isMicMuted);
    this.els.iconMicOn.classList.toggle("is-hidden", isMicMuted);
    this.els.iconMicOff.classList.toggle("is-hidden", !isMicMuted);
  }

  updateSpeakerUi(isSpeakerMuted) {
    this.els.btnSpeaker.setAttribute("aria-pressed", String(isSpeakerMuted));
    this.els.btnSpeaker.classList.toggle("is-muted", isSpeakerMuted);
    this.els.iconSpeakerOn.classList.toggle("is-hidden", isSpeakerMuted);
    this.els.iconSpeakerOff.classList.toggle("is-hidden", !isSpeakerMuted);
  }

  updateSessionUi(sessionState) {
    const active = sessionState.isSessionActive;
    this.els.btnSession.setAttribute("aria-pressed", String(active));
    this.els.btnSession.classList.toggle("is-active", active);
    this.els.btnSessionLabel.textContent = active ? "END SESSION" : "LIVE SESSION";
    this.updateMicUi(sessionState);
  }

  appendSystemMessage(text) {
    this.els.transcriptEmpty.classList.add("is-hidden");
    this.els.transcriptLog.appendChild(createBubbleElement("system", "System", text));
    this.counts.messages += 1;
    this.updateMessageCount();
    this.els.transcriptLog.scrollTop = this.els.transcriptLog.scrollHeight;
  }

  appendTranscript(role, text, finished = false) {
    if (!text) return;
    this.els.transcriptEmpty.classList.add("is-hidden");
    const otherRole = role === "user" ? "agent" : "user";
    this.activeBubbles[otherRole] = null;

    let active = this.activeBubbles[role];
    if (!active) {
      const label = role === "user" ? "You" : "Athena";
      const bubbleEl = createBubbleElement(role, label, text);
      this.els.transcriptLog.appendChild(bubbleEl);
      this.counts.messages += 1;
      this.updateMessageCount();
      active = { textEl: bubbleEl.querySelector(".bubble-text"), content: text };
      this.activeBubbles[role] = active;
    } else {
      active.content = text.startsWith(active.content) ? text : active.content + text;
      active.textEl.textContent = active.content;
    }

    if (role === "agent") {
      this.els.engineInsight.textContent = active.content;
    }
    if (finished) {
      this.activeBubbles[role] = null;
    }
    this.els.transcriptLog.scrollTop = this.els.transcriptLog.scrollHeight;
  }

  finalizeTurns() {
    this.activeBubbles.user = null;
    this.activeBubbles.agent = null;
  }

  clearAgentBubble() {
    this.activeBubbles.agent = null;
  }

  clearTranscript() {
    this.finalizeTurns();
    this.counts.messages = 0;
    clearPanelList(
      this.els.transcriptLog,
      ".transcript-bubble",
      this.els.transcriptEmpty,
      this.els.messageCount,
      "0 messages"
    );
  }

  appendVisionLog(text, kind = "snapshot") {
    this.els.visionLogEmpty.classList.add("is-hidden");
    const isStream = kind === "stream" || kind === "stream-local";
    const isLocal = kind === "local" || kind === "stream-local";
    const badgeLabel = kind === "stream" ? "1 FPS" : isLocal ? "LOCAL" : "SNAPSHOT";

    if (isStream && this.activeStreamLogItem) {
      this._updateStreamLogItem(badgeLabel, text, isLocal);
      return;
    }

    const item = this._createVisionLogItem(badgeLabel, text, isLocal);
    this.els.visionLogList.appendChild(item);
    this.counts.visionLogs += 1;
    this.els.visionLogCount.textContent = `${this.counts.visionLogs} captured`;
    this.activeStreamLogItem = isStream ? item : null;

    const items = this.els.visionLogList.querySelectorAll(".vision-log-item");
    if (items.length > 50) items[0].remove();
    this.els.visionLogList.scrollTop = this.els.visionLogList.scrollHeight;
  }

  _updateStreamLogItem(badgeLabel, text, isLocal) {
    this.activeStreamLogItem.classList.toggle("is-local", isLocal);
    this.activeStreamLogItem.querySelector(".vision-log-badge").textContent = badgeLabel;
    this.activeStreamLogItem.querySelector(".vision-log-time").textContent = formatTimestamp();
    this.activeStreamLogItem.querySelector(".vision-log-text").textContent = text;
  }

  _createVisionLogItem(badgeLabel, text, isLocal) {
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
    return item;
  }

  appendResourceLink({ title, url, description = "", category = "reference" }) {
    if (!isSafeHttpUrl(url)) return;

    this.els.resourceEmpty.classList.add("is-hidden");
    const item = this._createResourceCard(title, url, description, category);
    this.els.resourceList.appendChild(item);
    this.counts.resources += 1;
    const label = this.counts.resources === 1 ? "link" : "links";
    this.els.resourceCount.textContent = `${this.counts.resources} ${label}`;
    this.els.resourceList.scrollTop = this.els.resourceList.scrollHeight;

    this._pinResourceToChat(title, url, description);
    this.setEngineStatus(
      "RESOURCE PINNED",
      `Pinned "${title || url}" in Visual Canvas and Conversational Log.`
    );
  }

  _createResourceCard(title, url, description, category) {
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
    return item;
  }

  _pinResourceToChat(title, url, description) {
    this.els.transcriptEmpty.classList.add("is-hidden");
    const bubble = createBubbleElement("agent", "Athena · Resource", description || title || url);
    bubble.appendChild(createExternalAnchor("chat-resource-link", url, `${title || url} ↗`));
    this.els.transcriptLog.appendChild(bubble);
    this.counts.messages += 1;
    this.updateMessageCount();
    this.els.transcriptLog.scrollTop = this.els.transcriptLog.scrollHeight;
  }

  handleToolEvent(tool, data) {
    if (!data || typeof data !== "object") return;
    if (tool === "gcp_assistant") {
      const serviceName = String(data.service || "CLOUD").toUpperCase();
      this.setEngineStatus(
        `GCP · ${serviceName}`,
        data.summary || "Checked Google Cloud Platform reference."
      );
      return;
    }
    if (tool === "learning_assistant") {
      const progress = data.progress || {};
      const studied = Array.isArray(progress.topics_studied) ? progress.topics_studied.length : 0;
      const modeName = String(data.mode || "STUDY").toUpperCase();
      this.setEngineStatus(
        `LEARNING · ${modeName}`,
        `Topic: ${data.topic || "General"} (${studied} topics · ${progress.quizzes_started || 0} quizzes).`
      );
    }
  }

  setEngineStatus(heading, insight) {
    this.els.engineStatusHeading.textContent = heading;
    if (insight !== undefined) {
      this.els.engineInsight.textContent = insight;
    }
  }

  setVisionSourceUi({ active, source, label }) {
    this.els.visionBadge.classList.toggle("is-live", active);
    this.els.visionBadgeText.textContent = label;
    this.els.btnSourceCam.classList.toggle("is-active", source === "cam");
    this.els.btnSourceCam.setAttribute("aria-pressed", String(source === "cam"));
    this.els.btnSourceScreen.classList.toggle("is-active", source === "screen");
    this.els.btnSourceScreen.setAttribute("aria-pressed", String(source === "screen"));

    if (active) {
      const title = source === "cam" ? "CAMERA ACTIVE · 768x768" : "SCREEN SHARE ACTIVE · 768x768";
      this.setEngineStatus(title);
      return;
    }
    this.setEngineStatus(
      "VISION STANDBY",
      "Camera and screen feed are OFF. Athena cannot see until you turn on the video feed (V)."
    );
  }

  setStreamModeUi(streaming) {
    this.els.btnStream.setAttribute("aria-pressed", String(streaming));
    this.els.visionModePill.textContent = streaming ? "LIVE STREAM · 1 FPS" : "VISION STANDBY";
    this.els.visionModePill.classList.toggle("is-streaming", streaming);
    if (streaming) {
      this.setEngineStatus("LIVE STREAMING · 1 FPS");
      return;
    }
    this.setEngineStatus(
      "VISION STANDBY",
      "Video stream stopped. Click the video button (V) to resume camera or screen streaming."
    );
  }

  resetAllPanels() {
    this.clearTranscript();
    this.counts.visionLogs = 0;
    this.activeStreamLogItem = null;
    clearPanelList(
      this.els.visionLogList,
      ".vision-log-item",
      this.els.visionLogEmpty,
      this.els.visionLogCount,
      "0 captured"
    );
    this.counts.resources = 0;
    clearPanelList(
      this.els.resourceList,
      ".resource-item",
      this.els.resourceEmpty,
      this.els.resourceCount,
      "0 links"
    );
    this.setEngineStatus(
      "VISION STANDBY",
      "Session cleared. Start LIVE SESSION and speak naturally to Athena."
    );
  }

  drawWaveform(getAmplitude) {
    const canvas = this.els.waveformCanvas;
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

    window.requestAnimationFrame(() => this.drawWaveform(getAmplitude));
  }
}
