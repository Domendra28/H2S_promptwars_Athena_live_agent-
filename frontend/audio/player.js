/**
 * Web Audio API 24 kHz 16-bit mono PCM streaming player with barge-in queue flush.
 */
export class PcmAudioPlayer {
  constructor(sampleRate = 24000) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.gainNode = null;
    this.analyser = null;
    this.analyserData = null;
    this.nextStartTime = 0;
    this.activeSources = new Set();
    this.muted = false;
  }

  async init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: this.sampleRate });
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyserData = new Uint8Array(this.analyser.frequencyBinCount);

      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }

    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
    }
  }

  /**
   * Decode base64 16-bit signed little-endian PCM (24 kHz) and schedule playback.
   */
  async enqueueBase64Pcm(base64Data) {
    if (!base64Data) return;
    await this.init();

    const binaryStr = atob(base64Data);
    const byteLength = binaryStr.length;
    if (byteLength < 2) return;

    const bytes = new Uint8Array(byteLength);
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    const sampleCount = Math.floor(byteLength / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    const floatSamples = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      floatSamples[i] = view.getInt16(i * 2, true) / 32768;
    }

    const audioBuffer = this.ctx.createBuffer(1, sampleCount, this.sampleRate);
    audioBuffer.copyToChannel(floatSamples, 0);

    const source = this.ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode);

    const now = this.ctx.currentTime;
    const startAt = Math.max(now + 0.01, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // Ignore already-disconnected node
      }
    };

    source.start(startAt);
  }

  /**
   * Immediately flush all queued and playing audio buffers (used on barge-in).
   */
  clear() {
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop(0);
        source.disconnect();
      } catch {
        // Ignore if source already stopped
      }
    }
    this.activeSources.clear();
    if (this.ctx) {
      this.nextStartTime = this.ctx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
  }

  /**
   * Return normalized output RMS level (0..1) for waveform visualization.
   */
  getOutputLevel() {
    if (!this.analyser || !this.analyserData || this.activeSources.size === 0 || this.muted) {
      return 0;
    }
    this.analyser.getByteTimeDomainData(this.analyserData);
    let sumSq = 0;
    for (let i = 0; i < this.analyserData.length; i += 1) {
      const normalized = (this.analyserData[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    return Math.min(1, Math.sqrt(sumSq / this.analyserData.length) * 2.5);
  }

  async close() {
    this.clear();
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
      this.gainNode = null;
      this.analyser = null;
      this.analyserData = null;
    }
  }
}
