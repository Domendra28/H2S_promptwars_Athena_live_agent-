/**
 * Runtime backend URL configuration.
 * Uses same-origin ("") on localhost, Render, and Cloud Run; points to the
 * Render backend service when served from Vercel or another static host.
 */
const _host = window.location.hostname;
const _isSameOriginHost =
  _host === "localhost" ||
  _host === "127.0.0.1" ||
  _host === "[::1]" ||
  _host.endsWith(".onrender.com") ||
  _host.endsWith(".run.app");

window.ATHENA_BACKEND_URL =
  window.ATHENA_BACKEND_URL ||
  (_isSameOriginHost ? "" : "https://athena-vision-live-backend.onrender.com");
