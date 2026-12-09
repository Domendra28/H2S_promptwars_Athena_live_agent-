/**
 * Web Audio API 24 kHz 16-bit mono PCM streaming player backed by a continuous
 * AudioWorklet ring buffer for gapless playback and instant barge-in flushing.
 */
export class PcmAudioPlayer {
  constructor(sampleRate = 24000) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.gainNode = null;
    this.analyser = null;
    this.analyserData = null;
    this.workletNode = null;
    this.muted = false;
    this._initPromise = null;
  }

  async _loadWorkletModule(ctx, moduleUrl) {
    try {
      await ctx.audioWorklet.addModule(moduleUrl);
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
        await ctx.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }
  }

  async init() {
    if (this._initPromise) {
      return this._initPromise;
    }

    this._initPromise = (async () => {
      try {
        if (!this.ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          this.ctx = new AudioCtx();
          this.gainNode = this.ctx.createGain();
          this.gainNode.gain.value = this.muted ? 0 : 1;

          this.analyser = this.ctx.createAnalyser();
          this.analyser.fftSize = 256;
          this.analyserData = new Uint8Array(this.analyser.frequencyBinCount);

          await this._loadWorkletModule(this.ctx, "/audio/playback-processor.js");
          this.workletNode = new AudioWorkletNode(this.ctx, "pcm-playback-processor", {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { inputSampleRate: this.sampleRate },
          });

          this.workletNode.connect(this.gainNode);
          this.gainNode.connect(this.analyser);
          this.analyser.connect(this.ctx.destination);
        }

        if (this.ctx.state === "suspended") {
          await this.ctx.resume();
        }
      } catch (err) {
        this._initPromise = null;
        if (this.ctx) {
          try {
            await this.ctx.close();
          } catch {
            // Ignore close error
          }
          this.ctx = null;
        }
        this.workletNode = null;
        throw err;
      }
    })();

    return this._initPromise;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
    }
  }

  /**
   * Decode base64 16-bit signed little-endian PCM (24 kHz) and push into the ring buffer.
   */
  async enqueueBase64Pcm(base64Data) {
    if (!base64Data) return;
    if (!this.workletNode) {
      await this.init();
    } else if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }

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

    const transferBuffer = floatSamples.buffer;
    this.workletNode.port.postMessage(
      { type: "samples", buffer: transferBuffer },
      [transferBuffer]
    );
  }

  /**
   * Force playback of any remaining buffered samples at end of turn.
   */
  flush() {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: "flush" });
    }
  }

  /**
   * Immediately flush all queued and playing audio buffers (used on barge-in).
   */
  clear() {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: "clear" });
    }
  }

  /**
   * Return normalized output RMS level (0..1) for waveform visualization.
   */
  getOutputLevel() {
    if (!this.analyser || !this.analyserData || this.muted || !this.workletNode) {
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
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.workletNode = null;
    }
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
      this._initPromise = null;
    }
  }
}
