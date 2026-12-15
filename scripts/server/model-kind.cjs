// Works out what a model file is for (image, text, speech) by reading its header, so the
// app can file it under the right type no matter which tab it was added from.
//   GGUF         -> the "general.architecture" metadata ("qwen2", "gemma3" = text; "flux", "sdxl" = image;
//                   "clip" = a text model's vision add-on)
//   safetensors  -> tensor names ("model.diffusion_model.*" = Stable Diffusion; "model.layers.*" = an LLM)
//   .ckpt        -> Stable Diffusion checkpoints
//   whisper .bin -> the ggml magic "lmgg"
const fs = require("fs");

// Diffusion architectures stable-diffusion.cpp and city96's GGUF conversions write
const IMAGE_ARCHITECTURES = new Set([
  "sd1", "sd2", "sdxl", "sd3", "flux", "aura", "hyvid", "ltxv", "wan", "lumina2", "hidream", "cosmos", "chroma", "qwen_image",
]);

const { readGguf } = require("./gguf.cjs");
const HEADER_READ_BYTES = 4 * 1024 * 1024;

function readStart(filePath, length) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

function readSafetensorsKeys(filePath, buffer) {
  if (buffer.length < 8) return null;
  const headerLength = Number(buffer.readBigUInt64LE(0));
  if (!headerLength || headerLength > 200 * 1024 * 1024) return null;
  const header = headerLength + 8 <= buffer.length
    ? buffer.subarray(8, 8 + headerLength)
    : readStart(filePath, headerLength + 8).subarray(8);
  try {
    return Object.keys(JSON.parse(header.toString("utf8")));
  } catch (_) {
    return null;
  }
}

/**
 * @returns {{ kind: "image" | "text" | "speech" | "unknown", detail: string }}
 *   detail is the architecture or a short reason, for messages
 */
function detectModelKind(filePath) {
  const lower = String(filePath).toLowerCase();
  let buffer;
  try {
    buffer = readStart(filePath, lower.endsWith(".safetensors") ? HEADER_READ_BYTES : 8);
  } catch (_) {
    return { kind: "unknown", detail: "unreadable" };
  }

  if (buffer.toString("latin1", 0, 4) === "GGUF") {
    let architecture;
    try { architecture = readGguf(filePath).architecture; } catch { /* unknown header */ }
    if (!architecture) return { kind: "unknown", detail: "gguf" };
    if (IMAGE_ARCHITECTURES.has(architecture.toLowerCase())) return { kind: "image", detail: architecture };
    // "clip" is the mmproj file that gives a text model vision; it lives with the text models
    return { kind: "text", detail: architecture };
  }

  if (buffer.toString("latin1", 0, 4) === "lmgg") return { kind: "speech", detail: "whisper" };

  if (lower.endsWith(".ckpt")) return { kind: "image", detail: "checkpoint" };

  if (lower.endsWith(".safetensors")) {
    const keys = readSafetensorsKeys(filePath, buffer);
    if (!keys) return { kind: "unknown", detail: "safetensors" };
    const has = (pattern) => keys.some((key) => pattern.test(key));
    if (has(/^(model\.diffusion_model|first_stage_model|cond_stage_model|conditioner|double_blocks|single_blocks|joint_blocks)\./)) {
      return { kind: "image", detail: "diffusion" };
    }
    if (has(/^(model\.)?layers\.\d+\.(self_attn|mlp)\./) || has(/^lm_head\./)) return { kind: "text", detail: "transformer" };
    return { kind: "unknown", detail: "safetensors" };
  }

  return { kind: "unknown", detail: "" };
}

// Memoised by path, size and modified time so model lists stay fast
const cache = new Map();
function detectModelKindCached(filePath) {
  try {
    const stats = fs.statSync(filePath);
    const key = `${filePath}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.ino}`;
    if (!cache.has(key)) {
      const result = detectModelKind(filePath);
      // A copy operation can hold an exclusive lock even at the final size.
      if (result.detail === "unreadable") return result;
      cache.set(key, result);
    }
    return cache.get(key);
  } catch (_) {
    return { kind: "unknown", detail: "missing" };
  }
}

module.exports = { detectModelKind, detectModelKindCached, IMAGE_ARCHITECTURES };
