/**
 * Runtime backend URL configuration.
 * Uses same-origin ("") on localhost, Render, and Cloud Run; points to the
 * Render backend service when served from Vercel or another static host.
 */
(() => {
  const host = window.location.hostname;
  const isSameOriginHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".onrender.com") ||
    host.endsWith(".run.app");

  window.ATHENA_BACKEND_URL =
    window.ATHENA_BACKEND_URL ||
    (isSameOriginHost ? "" : "https://athena-vision-live-backend.onrender.com");
})();
