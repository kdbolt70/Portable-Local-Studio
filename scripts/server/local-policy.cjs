// Studio serves its own UI on loopback. Native tools such as the PowerShell
// smoke tests do not send browser headers. This is not user authentication.
function allowLocalRequest({ headers, method }, port) {
  const host = headers.host?.toLowerCase();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
  const site = headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = headers.origin;
  if (origin === undefined) return method === "GET" || method === "HEAD" || !site;
  if (origin === `http://${host}`) return true;
  // Vite's existing development proxy rewrites Host to 127.0.0.1:1422.
  return port === 1422 && site === "same-origin" &&
    (origin === "http://localhost:1420" || origin === "http://127.0.0.1:1420");
}

function disabledVoiceRoute(url) {
  return url.startsWith("/api/tts/") || url.startsWith("/tts-outputs/");
}

// The unprefixed model controls and proxy belong to the image generator.
// Keep shared download progress, model recovery and /api/llm/* available.
const imageRoutes = new Set([
  "/api/restart-backend", "/api/stop-backend", "/api/download-backend",
  "/api/generation-progress", "/api/openvino-generate", "/api/openvino-models",
  "/api/download-openvino-model", "/api/download-model", "/api/import-model",
  "/api/delete-model", "/api/save-output", "/api/delete-outputs",
]);
function disabledImageRoute(url) {
  return url.startsWith("/v1/") || url.startsWith("/sdapi/") ||
    imageRoutes.has(url.split("?")[0]);
}

// Chat history and attachment text never supply an implicit network query.
function onlineQuery(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 300) {
    throw new Error("Review the Web search text and use 1 to 300 characters.");
  }
  return value.trim();
}

module.exports = { allowLocalRequest, disabledVoiceRoute, disabledImageRoute, onlineQuery };
