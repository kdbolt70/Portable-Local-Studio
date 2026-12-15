const path = require("node:path");
const { promisify } = require("node:util");
const runFile = promisify(require("node:child_process").execFile);

function fallback(reason) {
  return { source: "fallback", recommendations: null, reason };
}

function createRecommender(root, run = runFile) {
  const bundled = path.join(root, "app", "tools", "llmfit", process.platform === "win32" ? "llmfit.exe" : "llmfit");
  const binary = process.platform !== "win32" && !require("node:fs").existsSync(bundled) ? "llmfit" : bundled;
  const cache = new Map();
  let pending;

  async function probe(useCase, limit, key) {
    const args = ["recommend", "--json", "--limit", String(limit), "--use-case", useCase, "--force-runtime", "llamacpp"];
    try {
      const { stdout } = await run(binary, args, { timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true });
      const data = JSON.parse(stdout);
      if (!data?.system || !Array.isArray(data.models)) return fallback("invalid-output");
      const result = { source: "llmfit", recommendations: data, sampledAt: new Date().toISOString() };
      cache.set(key, result);
      return result;
    } catch (error) {
      if (error.code === "ENOENT") return fallback("missing");
      if (error.killed) return fallback("timeout");
      return fallback(error instanceof SyntaxError ? "invalid-output" : "failed");
    }
  }

  return async (useCase, limit) => {
    if (!["chat", "general", "coding", "reasoning", "multimodal", "embedding"].includes(useCase) ||
        !Number.isInteger(limit) || limit < 1 || limit > 20) return fallback("invalid-request");
    const key = useCase + ":" + limit;
    const cached = cache.get(key);
    if (cached && Date.now() - Date.parse(cached.sampledAt) < 60000) return cached;
    if (pending) return pending.key === key ? pending.result : fallback("busy");
    pending = { key, result: probe(useCase, limit, key).finally(() => { pending = null; }) };
    return pending.result;
  };
}

module.exports = { createRecommender };
