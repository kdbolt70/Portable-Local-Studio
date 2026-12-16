const { publicQuality } = require("./model-catalog.cjs");

const targets = { fast: 4096, balanced: 8192, maximum: 16384 };

// Only compare questions shared by text and vision models. Unknown is not zero.
function review(model, projector, { previewVerification = false } = {}) {
  const { catalog, eligibility } = model;
  if (!["general", "multimodal"].includes(catalog?.category)) return { excluded: "outside-general-chat" };
  if (!catalog.included || !["testing", "approved"].includes(catalog.status) || model.capabilities?.chat !== "verified") {
    return { excluded: "review-required" };
  }
  const quality = publicQuality(catalog.quality);
  const scores = quality && [quality.chat, quality.reasoning, quality.retrieval, quality.coding];
  if (!scores || scores.includes(null)) return { excluded: "untested" };
  if (!quality.chat || !quality.retrieval) return { excluded: "quality-floor" };
  if (projector && (!catalog.visionProjector || projector.catalog?.sha256 !== catalog.visionProjector ||
      model.capabilities.vision !== "verified" || !(quality.vision > 0))) return { excluded: "vision-review" };
  const rating = { quality, passed: scores.reduce((sum, n) => sum + n, 0) };
  if (!eligibility.recommend) {
    const pending = previewVerification && !eligibility.warning && [model, projector].filter(Boolean).every(file =>
      ["catalog", "verified"].includes(file.identity) && file.catalog?.included &&
      ["testing", "approved"].includes(file.catalog.status));
    if (!pending) return { excluded: "verification-required" };
    return { ...rating, pendingVerification: true, excluded: "verification-required" };
  }
  return rating;
}

// Search only settings the caller left automatic. Keep the actual preview intact.
// The order is also the tie-breaker between equally useful configurations.
function* configurations(model, settings, backends, preference) {
  const explicit = settings.preferredBackend && settings.preferredBackend !== "auto";
  const limit = model.metadata?.contextLength || Infinity;
  const contexts = settings.contextSize ? [settings.contextSize] :
    [16384, 8192, 4096, 2048].filter(n => n <= targets[preference] && n <= limit);
  for (const backend of backends) {
    if (explicit && settings.preferredBackend !== backend.key) continue;
    if (backend.key === "cpu" && settings.gpuLayers > 0) continue;
    if (!explicit && settings.gpuLayers === 0 && backend.key !== "cpu") continue;
    const autoCache = settings.cacheTypeK === undefined && settings.cacheTypeV === undefined;
    for (const contextSize of contexts) {
      if (contextSize > limit) continue;
      const input = { ...settings, preferredBackend: backend.key, contextSize,
        cacheTypeK: settings.cacheTypeK ?? "q8_0", cacheTypeV: settings.cacheTypeV ?? "q8_0",
        batchSize: settings.batchSize ?? 512, ubatchSize: settings.ubatchSize ?? 512,
        gpuLayers: backend.key === "cpu" ? 0 : settings.gpuLayers ?? -1 };
      if (autoCache && preference === "maximum") {
        yield { backend, input: { ...input, cacheTypeK: "f16", cacheTypeV: "f16" } };
      }
      yield { backend, input };
      // At each target try reducing temporary buffers before giving up context.
      if (settings.batchSize === undefined || settings.ubatchSize === undefined) {
        yield { backend, input: { ...input, batchSize: settings.batchSize ?? 128,
          ubatchSize: settings.ubatchSize ?? 128 } };
      }
      if (autoCache && preference === "fast") {
        yield { backend, input: { ...input, cacheTypeK: "q4_0", cacheTypeV: "q4_0" } };
      }
      const blocks = model.metadata?.blockCount;
      if (backend.key !== "cpu" && settings.gpuLayers === undefined &&
          Number.isInteger(blocks) && blocks >= 2 && blocks <= 1024) {
        yield { backend, input: { ...input, gpuLayers: Math.floor(blocks / 2) } };
      }
    }
  }
}

function describeConfiguration(estimate, settings, backend, fileMiB) {
  const gpuWeights = estimate.pools.filter(p => p.id !== "Host").reduce((n, p) => n + p.weights, 0);
  const hostWeights = estimate.pools.find(p => p.id === "Host").weights + estimate.extraHostMiB;
  const placement = !gpuWeights ? "cpu" : settings.gpuLayers === -1 ? "full" : "partial";
  const spareMiB = Math.min(estimate.ram.remaining - estimate.ram.reserve,
    estimate.vram ? estimate.vram.remaining - estimate.vram.reserve : Infinity);
  const { contextSize, gpuLayers, batchSize, ubatchSize, cacheTypeK, cacheTypeV, flashAttn, mmap } = settings;
  return {
    settings: { preferredBackend: backend.key, contextSize, gpuLayers, batchSize, ubatchSize, cacheTypeK, cacheTypeV, flashAttn, mmap },
    placement, hostWeights, fileMiB, spareMiB, ram: estimate.ram, vram: estimate.vram,
  };
}

// Weight placement and size are provisional workload proxies, never tokens/sec.
function rank(rows, preference) {
  const choices = rows.filter(row => row.configuration);
  const best = choices.reduce((n, row) => Math.max(n, row.passed), 0);
  function criteria(row) {
    const { placement, hostWeights, fileMiB, settings, spareMiB } = row.configuration;
    const full = Number(placement === "full");
    const light = Number(hostWeights <= 3072);
    const quality = row.passed;
    const context = settings.contextSize;
    const headroom = spareMiB;
    if (preference === "fast") return { fullOffload: full, lighterWorkload: full ? -fileMiB : -hostWeights,
      smallerModel: -fileMiB, quality, context, headroom };
    if (preference === "maximum") return { quality, context, fullOffload: full,
      lighterWorkload: -hostWeights, headroom };
    return { qualityBand: Number(quality >= best - 2), fullOffload: full, lightHost: light, quality, context, headroom };
  }
  const difference = (a, b) => Object.keys(a.keys).find(key => a.keys[key] !== b.keys[key]);
  const sorted = choices.map(row => ({ row, keys: criteria(row) })).sort((a, b) => {
    const key = difference(a, b);
    if (key) return b.keys[key] - a.keys[key];
    return a.row.id.localeCompare(b.row.id) || a.row.filename.localeCompare(b.row.filename);
  });
  const decidingFactor = sorted.length > 1 ? difference(sorted[0], sorted[1]) || "stableOrder" : "onlyQualified";
  return { ranking: sorted.map(({ row }) => row.filename), decidingFactor };
}

module.exports = { targets, review, configurations, describeConfiguration, rank };
