const { resolveFeatures } = require("./model-catalog.cjs");

const { targets, review, configurations, describeConfiguration, rank } = require("./model-ranking.cjs");

const integer = (min, max) => n => Number.isInteger(n) && n >= min && n <= max;
const cacheType = type => ["q4_0", "q8_0", "f16"].includes(type);
const validators = {
  previewFilename: name => typeof name === "string" && name.length <= 255 && /^[^\\/:\x00-\x1f]+\.gguf$/i.test(name),
  preference: key => typeof key === "string" && Object.hasOwn(targets, key),
  preferredBackend: key => ["auto", "cpu", "vulkan", "cuda", "hip", "rocm", "sycl", "metal", "system"].includes(key),
  contextSize: n => n === 0 || integer(512, 32768)(n),
  gpuLayers: integer(-1, 1024),
  batchSize: integer(64, 2048),
  ubatchSize: integer(64, 2048),
  cacheTypeK: cacheType, cacheTypeV: cacheType,
  flashAttn: value => typeof value === "boolean",
  mmap: value => typeof value === "boolean",
  mlock: value => typeof value === "boolean",
};

function validSettings(settings) {
  return !!settings && typeof settings === "object" && !Array.isArray(settings) &&
    Object.entries(settings).every(([key, value]) => Object.hasOwn(validators, key) && validators[key](value));
}

function orderBackends(candidates, requested, saved) {
  const preferred = String(requested || saved || "").toLowerCase();
  return [...candidates].sort((a, b) => Number(b.key === preferred) - Number(a.key === preferred));
}

// Reserve is a provisional policy margin, not measured runtime overhead.
function budget(required, available, floor) {
  const reserve = Math.max(floor, Math.ceil(required * 0.15));
  return { required, available, reserve, remaining: available - required };
}

function assess(pools, backend, snapshot, projectorMiB = 0, fileMiB = 0) {
  const unknown = reason => ({ fit: "unknown", reason });
  if (!Number.isFinite(snapshot.ramFreeMiB) || snapshot.ramFreeMiB < 0) return unknown("host-memory");
  const host = pools.find(p => p.id === "Host");
  const gpu = pools.filter(p => p.id !== "Host" && p.total > 0);
  // b11418 CPU --fit-print can report much less than the actual GGUF
  // (2504 MiB for an 8585 MiB file). Budget any unaccounted weights on the host.
  const extraHostMiB = Math.max(0, fileMiB - pools.reduce((sum, p) => sum + p.weights, 0));
  const hostMiB = host.total + extraHostMiB;
  if (gpu.length > 1) return unknown("multiple-gpus");
  if (!gpu.length && backend.key !== "cpu") return unknown("gpu-allocation-unknown");
  // The estimator excludes mmproj. Allow room for staging on the host and a
  // device copy, counting only once when both use the same physical memory.
  let ram = budget(hostMiB + projectorMiB, snapshot.ramFreeMiB, 1024);
  let vram = null;
  if (gpu.length) {
    const device = backend.devices.find(d => d.id === gpu[0].id);
    if (!device || device.name !== snapshot.gpuName || !["likely_shared", "likely_dedicated"].includes(device.memory_kind) ||
        backend.devices.filter(d => d.name === device.name).length !== 1) return unknown("gpu-identity");
    const age = snapshot.time - Date.parse(snapshot.vramSampledAt);
    if (!Number.isFinite(age) || age < 0 || age > 15000 || !Number.isFinite(snapshot.vramFreeMiB) ||
        snapshot.vramFreeMiB < 0 || snapshot.vramFreeMiB > Math.ceil(device.vram_gb * 1024)) return unknown("gpu-memory");
    const required = gpu[0].total + projectorMiB;
    vram = budget(required, snapshot.vramFreeMiB, 512);
    if (device.memory_kind === "likely_shared") {
      ram = budget(hostMiB + required, snapshot.ramFreeMiB, 1024);
      vram.shared = true;
    }
  }
  const memory = { ram, vram, extraHostMiB };
  const limiting = vram && vram.remaining - vram.reserve < ram.remaining - ram.reserve ? "vram" : "ram";
  if (snapshot.activeModel && memory[limiting].remaining < memory[limiting].reserve) {
    return { ...memory, ...unknown("worker-active") };
  }
  if (ram.remaining < 0 || vram?.remaining < 0) {
    return { ...memory, fit: "unlikely", reason: ram.remaining < 0 ? "ram" : "vram" };
  }
  if (memory[limiting].remaining < memory[limiting].reserve) return { ...memory, fit: "tight", reason: limiting };
  return { ...memory, fit: "fits", reason: gpu.length ? "headroom" : "cpu-only" };
}

async function evaluateLibrary({ models, settings, candidates, saved, resolve, probe, snapshot, signal }) {
  const { preference = "balanced", previewFilename, ...requested } = settings;
  const rows = [];
  for (const model of models) {
    // Match only existing inventory entries. Keep the full inventory for projector resolution.
    if (model.isProjector || (previewFilename && model.filename !== previewFilename)) continue;
    const policy = model.eligibility;
    const row = { filename: model.filename, id: model.catalog?.id, category: model.catalog?.category,
      eligible: policy.recommend, fit: "unknown", reason: "unavailable" };
    rows.push(row);
    if (!policy.manual || model.metadataLimited) continue;
    if (model.changed || model.catalog?.status === "restricted") {
      row.reason = "review-required";
      continue;
    }
    const ordered = orderBackends(candidates, requested.preferredBackend, saved[model.filename]?.preferredBackend);
    const backend = ordered[0];
    if (!backend) { row.reason = "no-backend"; continue; }
    const { projector } = resolveFeatures(model, models);
    if (model.catalog?.visionProjector && !projector) { row.reason = "missing-projector"; continue; }
    row.projectorMiB = projector ? Math.ceil(projector.sizeBytes / 2 ** 20) : 0;
    const fileMiB = Math.ceil(model.sizeBytes / 2 ** 20);
    // Share identical probes between the original preview, optimizer and manual hints.
    const estimates = new Map();
    async function estimate(target, input) {
      const effective = resolve(model.filename, input, target, projector);
      const key = JSON.stringify([target.key, effective]);
      if (estimates.has(key)) return estimates.get(key);
      const result = signal.aborted ? { error: "cancelled" } : await probe(model, target, effective, signal);
      const value = { backend: target.key, settings: effective, fit: "unknown", reason: result.error };
      if (result.pools) {
        Object.assign(value, { pools: result.pools, evidence: "llama-fit-params",
          accelerated: result.pools.some(p => p.id !== "Host" && p.weights > 0) },
          assess(result.pools, target, snapshot, row.projectorMiB, fileMiB));
      }
      estimates.set(key, value);
      return value;
    }
    Object.assign(row, await estimate(backend, requested), review(model, projector, { previewVerification: true }));
    // Estimate an unverified catalog pair for first use. Keep it out of
    // ordinary recommendations until both files pass the digest check.
    if (!previewFilename && (!row.excluded || row.pendingVerification) && !snapshot.activeModel) {
      const unavailable = new Set();
      for (const { backend: target, input } of configurations(model, requested, ordered, preference)) {
        if (signal.aborted) break;
        if (unavailable.has(target)) continue;
        const trial = await estimate(target, input);
        if (trial.fit === "unknown") unavailable.add(target);
        if (trial.fit !== "fits") continue;
        row.configuration = describeConfiguration(trial, trial.settings, target, fileMiB);
        break;
      }
      if (!row.configuration) row.excluded = "no-fitting-configuration";
    }
    if (row.fit !== "tight" && row.fit !== "unlikely") continue;
    const cpu = candidates.find(b => b.key === "cpu");
    const alternatives = [];
    if (row.settings.contextSize > 2048) {
      alternatives.push([backend, { contextSize: row.settings.contextSize > 4096 ? 4096 : 2048 }]);
    }
    const blocks = model.metadata?.blockCount;
    if (row.reason === "vram" && integer(2, 1024)(blocks)) {
      const layers = row.settings.gpuLayers < 0 ? blocks : Math.min(blocks, row.settings.gpuLayers);
      // The Settings slider reserves 50 for full offload.
      const half = Math.floor(layers / 2);
      if (half > 0) alternatives.push([backend, { gpuLayers: previewFilename ? Math.min(49, half) : half }]);
    }
    if (cpu && backend !== cpu) alternatives.push([cpu, { preferredBackend: "cpu", contextSize: Math.min(2048, row.settings.contextSize) }]);
    for (const [target, change] of alternatives) {
      if (signal.aborted) break;
      const trial = await estimate(target, { ...requested, ...change });
      if (trial.fit === "fits") {
        row.suggestion = change;
        break;
      }
    }
  }
  const startupRanking = signal.aborted || snapshot.activeModel || previewFilename ? [] : rank(rows, preference).ranking;
  for (const row of rows) {
    if (!row.pendingVerification) continue;
    row.startupSettings = row.configuration?.settings;
    delete row.configuration;
  }
  const { ranking, decidingFactor } = signal.aborted || snapshot.activeModel || previewFilename ? { ranking: [] } : rank(rows, preference);
  const winner = rows.find(row => row.filename === ranking[0]);
  const reason = signal.aborted ? "cancelled" : previewFilename ? "preview" : snapshot.activeModel ? "worker-active" :
    winner ? decidingFactor : rows.some(row => row.excluded === "verification-required") ?
      "verification-required" : "no-qualified-model";
  return { startupRanking, snapshot, unit: "MiB", provisional: true, models: rows, preference, ranking,
    recommendation: winner?.filename ?? null, recommendedSettings: winner?.configuration.settings ?? null,
    recommendationReason: reason };
}

module.exports = { validSettings, orderBackends, assess, evaluateLibrary };
