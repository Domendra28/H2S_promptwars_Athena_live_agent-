/**
 * Continuous AudioWorkletProcessor for gapless 24 kHz mono PCM playback.
 * Resamples smoothly across chunk boundaries to prevent clicks, gaps, and beeps.
 */
class PcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.inputSampleRate = options?.processorOptions?.inputSampleRate || 24000;
    this.prebufferSamples = Math.round(this.inputSampleRate * 0.02); // 20 ms jitter buffer

    // Ring buffer capacity: 30 seconds @ 24 kHz
    this.capacity = this.inputSampleRate * 30;
    this.ring = new Float32Array(this.capacity);
    this.readPos = 0;
    this.writePos = 0;
    this.buffered = 0;

    this.isPlaying = false;
    this.fracPos = 0;
    this.currentSample = 0;
    this.nextSample = 0;
    this.hasCurrent = false;
    this.fadeSample = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === "clear") {
        this.readPos = 0;
        this.writePos = 0;
        this.buffered = 0;
        this.isPlaying = false;
        this.fracPos = 0;
        this.hasCurrent = false;
        this.currentSample = 0;
        this.nextSample = 0;
        return;
      }

      if (msg.type === "flush") {
        if (this.buffered > 0) {
          this.isPlaying = true;
        }
        return;
      }

      if (msg.type === "samples" && msg.buffer) {
        const samples = new Float32Array(msg.buffer);
        this._pushSamples(samples);
      }
    };
  }

  _pushSamples(samples) {
    for (let i = 0; i < samples.length; i += 1) {
      if (this.buffered >= this.capacity) {
        // Drop oldest sample if buffer overflows
        this.readPos = (this.readPos + 1) % this.capacity;
        this.buffered -= 1;
      }
      this.ring[this.writePos] = samples[i];
      this.writePos = (this.writePos + 1) % this.capacity;
      this.buffered += 1;
    }

    if (!this.isPlaying && this.buffered >= this.prebufferSamples) {
      this.isPlaying = true;
    }
  }

  _popSample() {
    if (this.buffered <= 0) return null;
    const s = this.ring[this.readPos];
    this.readPos = (this.readPos + 1) % this.capacity;
    this.buffered -= 1;
    return s;
  }

  process(_inputs, outputs) {
    const outputChannels = outputs[0];
    if (!outputChannels || outputChannels.length === 0) {
      return true;
    }

    const out0 = outputChannels[0];
    const frames = out0.length;
    const step = this.inputSampleRate / sampleRate;

    if (!this.isPlaying) {
      // Smoothly decay any residual tail to zero to avoid pops
      for (let i = 0; i < frames; i += 1) {
        this.fadeSample *= 0.92;
        out0[i] = Math.abs(this.fadeSample) < 1e-5 ? 0 : this.fadeSample;
      }
      for (let ch = 1; ch < outputChannels.length; ch += 1) {
        outputChannels[ch].set(out0);
      }
      return true;
    }

    for (let i = 0; i < frames; i += 1) {
      if (!this.hasCurrent) {
        const first = this._popSample();
        const second = this._popSample();
        if (first === null) {
          this.isPlaying = false;
          this.fadeSample *= 0.92;
          out0[i] = this.fadeSample;
          continue;
        }
        this.currentSample = first;
        this.nextSample = second !== null ? second : first;
        this.hasCurrent = true;
        this.fracPos = 0;
      }

      const value =
        this.currentSample + (this.nextSample - this.currentSample) * this.fracPos;
      out0[i] = value;
      this.fadeSample = value;

      this.fracPos += step;
      while (this.fracPos >= 1) {
        this.fracPos -= 1;
        this.currentSample = this.nextSample;
        const pulled = this._popSample();
        if (pulled === null) {
          this.isPlaying = false;
          this.hasCurrent = false;
          this.fracPos = 0;
          break;
        }
        this.nextSample = pulled;
      }
    }

    for (let ch = 1; ch < outputChannels.length; ch += 1) {
      outputChannels[ch].set(out0);
    }
    return true;
  }
}

registerProcessor("pcm-playback-processor", PcmPlaybackProcessor);
