/**
 * Camera / Screen Share capture -> 768x768 offscreen canvas -> JPEG encoder
 * supporting single snapshots and capped 1 FPS (1000 ms) streaming.
 */
export class VisionController {
  constructor({ videoEl, onFrame, onStatusChange, onStreamChange, onError }) {
    this.videoEl = videoEl;
    this.onFrame = onFrame;
    this.onStatusChange = onStatusChange;
    this.onStreamChange = onStreamChange;
    this.onError = onError;

    this.source = "cam"; // "cam" | "screen"
    this.stream = null;
    this.isStreaming = false;
    this.streamTimer = null;
    this.snapshotCounter = 0;

    this.canvasSize = 768;
    this.jpegQuality = 0.75;
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvasSize;
    this.canvas.height = this.canvasSize;
    this.ctx = this.canvas.getContext("2d", { alpha: false });
  }

  get hasActiveVideo() {
    if (!this.stream) return false;
    const tracks = this.stream.getVideoTracks();
    return tracks.some((t) => t.readyState === "live");
  }

  async setSource(nextSource) {
    if (nextSource !== "cam" && nextSource !== "screen") return false;
    const wasActive = this.hasActiveVideo;
    const sourceChanged = this.source !== nextSource;
    this.source = nextSource;

    if (sourceChanged || !wasActive) {
      return this.startVideo();
    }
    return true;
  }

  async startVideo() {
    this.stopVideoTracksOnly();

    if (!navigator.mediaDevices) {
      this.onError?.("Media devices API unavailable in this browser context.");
      return false;
    }

    try {
      if (this.source === "cam") {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: "user",
          },
          audio: false,
        });
      } else {
        this.stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
      }

      const [videoTrack] = this.stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener("ended", () => {
          this.stopStream();
          this.videoEl.srcObject = null;
          this.videoEl.classList.remove("is-active", "is-mirrored");
          this.onStatusChange?.({
            active: false,
            source: this.source,
            label: "VISION OFFLINE",
          });
        });
      }

      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();
      this.videoEl.classList.add("is-active");
      this.videoEl.classList.toggle("is-mirrored", this.source === "cam");

      this.onStatusChange?.({
        active: true,
        source: this.source,
        label: this.source === "cam" ? "CAMERA READY" : "SCREEN READY",
      });
      return true;
    } catch (err) {
      this.onStatusChange?.({
        active: false,
        source: this.source,
        label: "VISION OFFLINE",
      });
      this.onError?.(
        this.source === "cam"
          ? `Camera permission denied or unavailable: ${err.message}`
          : `Screen share cancelled or unavailable: ${err.message}`
      );
      return false;
    }
  }

  stopVideoTracksOnly() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.videoEl.srcObject = null;
    this.videoEl.classList.remove("is-active", "is-mirrored");
  }

  stopAll() {
    this.stopStream();
    this.stopVideoTracksOnly();
    this.onStatusChange?.({
      active: false,
      source: this.source,
      label: "VISION OFFLINE",
    });
  }

  /**
   * Draw current video frame onto a 768x768 canvas and encode as JPEG.
   */
  _encodeCurrentFrame(mode) {
    if (!this.hasActiveVideo || this.videoEl.readyState < 2) {
      return null;
    }

    const vw = this.videoEl.videoWidth;
    const vh = this.videoEl.videoHeight;
    if (!vw || !vh) return null;

    const size = this.canvasSize;
    this.ctx.fillStyle = "#050607";
    this.ctx.fillRect(0, 0, size, size);

    if (this.source === "cam") {
      // Center-crop cover fit for camera frames
      const scale = Math.max(size / vw, size / vh);
      const drawW = vw * scale;
      const drawH = vh * scale;
      const dx = (size - drawW) / 2;
      const dy = (size - drawH) / 2;
      this.ctx.drawImage(this.videoEl, dx, dy, drawW, drawH);
    } else {
      // Aspect-preserving contain fit for screen share so edge text is never cropped
      const scale = Math.min(size / vw, size / vh);
      const drawW = vw * scale;
      const drawH = vh * scale;
      const dx = (size - drawW) / 2;
      const dy = (size - drawH) / 2;
      this.ctx.drawImage(this.videoEl, dx, dy, drawW, drawH);
    }

    const dataUrl = this.canvas.toDataURL("image/jpeg", this.jpegQuality);
    const base64 = dataUrl.split(",", 2)[1] || "";
    this.snapshotCounter += 1;
    const filename = `snapshot_${String(this.snapshotCounter).padStart(2, "0")}.jpg`;

    return {
      mode,
      base64,
      dataUrl,
      filename,
      resolution: `${size}x${size}`,
    };
  }

  async captureSnapshot() {
    if (!this.hasActiveVideo) {
      const started = await this.startVideo();
      if (!started) return null;
      // Wait briefly for first decoded frame
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    const frame = this._encodeCurrentFrame("snapshot");
    if (frame) {
      this.onFrame?.(frame);
    }
    return frame;
  }

  async toggleStream() {
    if (this.isStreaming) {
      this.stopStream();
      return false;
    }

    if (!this.hasActiveVideo) {
      const started = await this.startVideo();
      if (!started) return false;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    this.isStreaming = true;
    this.onStreamChange?.(true);

    // Send first frame immediately, then enforce capped 1000 ms (1 FPS) interval
    const first = this._encodeCurrentFrame("stream");
    if (first) this.onFrame?.(first);

    this.streamTimer = window.setInterval(() => {
      if (!this.isStreaming) return;
      const frame = this._encodeCurrentFrame("stream");
      if (frame) {
        this.onFrame?.(frame);
      }
    }, 1000);

    return true;
  }

  stopStream() {
    if (this.streamTimer !== null) {
      window.clearInterval(this.streamTimer);
      this.streamTimer = null;
    }
    if (this.isStreaming) {
      this.isStreaming = false;
      this.onStreamChange?.(false);
    }
  }
}
