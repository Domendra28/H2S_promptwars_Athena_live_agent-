/**
 * AudioWorkletProcessor that captures microphone input, resamples to 16 kHz
 * 16-bit signed mono PCM, and emits RMS amplitude for the live waveform.
 */
class MicPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSize = 224; // 14 ms @ 16 kHz
    this._fractionalPos = 0;
    this._lastSample = 0;
    this._buffer = new Int16Array(this.chunkSize);
    this._offset = 0;
    this._rmsSum = 0;
    this._rmsCount = 0;
  }

  process(inputs) {
    const inputChannels = inputs[0];
    if (!inputChannels || inputChannels.length === 0) {
      return true;
    }

    const channelCount = inputChannels.length;
    const frameLength = inputChannels[0].length;
    if (frameLength === 0) {
      return true;
    }

    // Mix down to mono if needed and compute RMS
    const mono = new Float32Array(frameLength);
    for (let i = 0; i < frameLength; i += 1) {
      let sum = 0;
      for (let ch = 0; ch < channelCount; ch += 1) {
        sum += inputChannels[ch][i] || 0;
      }
      const sample = sum / channelCount;
      mono[i] = sample;
      this._rmsSum += sample * sample;
      this._rmsCount += 1;
    }

    // Linear-interpolation resampling from `sampleRate` (e.g. 48 kHz) to 16 kHz
    const ratio = sampleRate / this.targetSampleRate;
    let pos = this._fractionalPos;

    while (pos < frameLength) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = idx === 0 && pos < 1 ? this._lastSample : mono[idx];
      const s1 = idx + 1 < frameLength ? mono[idx + 1] : mono[frameLength - 1];
      const interpolated = idx < 0 ? this._lastSample : s0 + (s1 - s0) * frac;

      const clamped = Math.max(-1, Math.min(1, interpolated));
      this._buffer[this._offset] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this._offset += 1;

      if (this._offset >= this.chunkSize) {
        const rms = this._rmsCount > 0 ? Math.sqrt(this._rmsSum / this._rmsCount) : 0;
        const outBuffer = this._buffer.buffer.slice(0);
        this.port.postMessage({ pcmBuffer: outBuffer, rms }, [outBuffer]);
        this._offset = 0;
        this._rmsSum = 0;
        this._rmsCount = 0;
      }

      pos += ratio;
    }

    this._fractionalPos = pos - frameLength;
    this._lastSample = mono[frameLength - 1];
    return true;
  }
}

registerProcessor("mic-pcm-processor", MicPcmProcessor);
