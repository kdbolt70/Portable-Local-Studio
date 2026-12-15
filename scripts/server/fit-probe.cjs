const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { fingerprint } = require("./model-catalog.cjs");

// b11418 --fit-print writes device, weights, context and compute in MiB.
// Diagnostics belong on stderr. Reject unfamiliar layouts instead of losing a pool.
function parseFit(stdout) {
  const pools = [];
  for (const line of stdout.trim().split(/\r?\n/)) {
    const match = /^(Host|(?:Vulkan|CUDA|SYCL|HIP|ROCm)\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/.exec(line.trim());
    if (!match || pools.some(p => p.id === match[1])) return null;
    const [weights, context, compute] = match.slice(2).map(Number);
    if (![weights, context, compute].every(n => Number.isSafeInteger(n) && n <= 2 ** 30)) return null;
    pools.push({ id: match[1], weights, context, compute, total: weights + context + compute });
  }
  if (!pools.some(p => p.id === "Host") || !pools.some(p => p.weights)) return null;
  return pools;
}

function createFitProbe(directory, run = execFile) {
  const cache = new Map();
  return async function probe(model, backend, settings, signal) {
    if (!backend.portable || !backend.detected) return { error: "unsupported-backend" };
    const tool = path.join(path.dirname(backend.path), process.platform === "win32" ? "llama-fit-params.exe" : "llama-fit-params");
    const file = path.join(directory, model.filename);
    if (path.dirname(file) !== path.resolve(directory) || !fs.existsSync(tool)) return { error: "tool-unavailable" };
    const args = ["--offline", "--fit-print", "on", "--model", file,
      "--ctx-size", String(settings.contextSize), "--n-gpu-layers", String(settings.gpuLayers),
      "--cache-type-k", settings.cacheTypeK, "--cache-type-v", settings.cacheTypeV,
      "--batch-size", String(settings.batchSize), "--ubatch-size", String(settings.ubatchSize),
      "--flash-attn", settings.flashAttn ? "on" : "auto", "--load-mode", settings.mmap ? "mmap" : "none"];
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size !== model.sizeBytes) return { error: "file-changed" };
      const snapshot = fingerprint(stat);
      // Cache allocation estimates. The caller applies a fresh free-memory
      // sample to them on each request.
      const key = JSON.stringify([tool, fingerprint(fs.statSync(tool)), snapshot, args, backend.devices.map(d => [d.id, d.name])]);
      const cached = cache.get(key);
      if (cached && Date.now() - cached.time < 60000) return { pools: cached.pools };
      const { stdout } = await run(tool, args, { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, signal });
      if (snapshot !== fingerprint(fs.lstatSync(file))) return { error: "file-changed" };
      const pools = parseFit(stdout);
      if (!pools) return { error: "unknown-format" };
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, { time: Date.now(), pools });
      return { pools };
    } catch (err) {
      return { error: err.killed ? "probe-timeout" : "probe-failed" };
    }
  };
}

module.exports = { createFitProbe, parseFit };
