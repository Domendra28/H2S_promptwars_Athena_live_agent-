/**
 * Load an AudioWorkletProcessor module with a Blob URL fallback for strict cache/proxy paths.
 */
export async function loadAudioWorkletModule(audioCtx, moduleUrl) {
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
