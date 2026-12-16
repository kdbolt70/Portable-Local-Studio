const test = require("node:test");
const assert = require("node:assert/strict");
const { validSettings, evaluateLibrary } = require("../server/model-fit.cjs");
const { eligibility } = require("../server/model-eligibility.cjs");
const { parseFit } = require("../server/fit-probe.cjs");

const time = Date.now();
const snapshot = { time, ramFreeMiB: 16000, gpuName: "GPU", vramFreeMiB: 11000,
  vramSampledAt: new Date(time).toISOString() };
const gpu = { key: "vulkan", devices: [{ id: "Vulkan0", name: "GPU", vram_gb: 12, memory_kind: "likely_dedicated" }] };
const cpu = { key: "cpu", devices: [] };

function pair(id, mib, scores, vision = false) {
  const [chat, reasoning, retrieval, coding] = scores;
  const metadata = { blockCount: 32, contextLength: 32768 };
  const reviewed = { included: true, status: "testing" };
  const projector = vision && { isProjector: true, identity: "verified", sizeBytes: 256 * 2 ** 20,
    filename: id + "-vision.gguf", catalog: { ...reviewed, sha256: id + "-digest" } };
  const model = {
    filename: id + ".gguf", sizeBytes: mib * 2 ** 20, metadata, identity: "verified",
    capabilities: { chat: "verified", vision: vision ? "verified" : "unsupported" },
    catalog: { ...reviewed, id, category: vision ? "multimodal" : "general",
      visionProjector: projector ? projector.catalog.sha256 : undefined,
      quality: { suite: "smoke-v1", chat, reasoning, retrieval, coding, vision: vision ? 2 : null } },
  };
  model.eligibility = eligibility(model, true, projector);
  return projector ? [model, projector] : [model];
}

const small = () => pair("small", 1200, [1, 1, 2, 1], true);
const large = () => pair("large", 6600, [2, 1, 2, 2], true);
const text = () => pair("text", 4400, [1, 2, 2, 1]);
function run(settings, overrides = {}) {
  return evaluateLibrary({
    models: [...text(), ...large(), ...small()], settings, candidates: [gpu, cpu], saved: {}, snapshot,
    resolve: (_, input, backend) => ({ ...input, gpuLayers: backend.key === "cpu" ? 0 : input.gpuLayers ?? -1 }),
    signal: new AbortController().signal,
    probe: async (model, backend, input) => {
      const size = model.sizeBytes / 2 ** 20;
      if (backend.key === "cpu") return { pools: parseFit("Host " + size + " 100 150") };
      const offload = input.gpuLayers === -1 ? size : size * input.gpuLayers / 32;
      return { pools: parseFit("Host " + (size - offload) + " 0 40\nVulkan0 " + offload + " 100 150") };
    },
    ...overrides,
  });
}

test("preference selects a model and tested settings without changing the original preview", async () => {
  for (const [preference, backend, winner, context] of [
    ["fast", "vulkan", "small", 4096], ["balanced", "vulkan", "large", 8192],
    ["maximum", "vulkan", "large", 16384], ["fast", "cpu", "small", 4096],
    ["balanced", "cpu", "small", 8192], ["maximum", "cpu", "large", 16384],
  ]) {
    const settings = Object.freeze({ preference, preferredBackend: backend });
    assert.ok(validSettings(settings));
    const report = await run(settings);
    assert.equal(report.recommendation, winner + ".gguf");
    assert.equal(report.recommendationReason, preference === "fast" ? "lighterWorkload" :
      preference === "balanced" && backend === "cpu" ? "lightHost" : "quality");
    assert.equal(report.ranking.length, 3);
    assert.equal(report.ranking[0], report.recommendation);
    assert.equal(report.recommendedSettings.preferredBackend, backend);
    assert.equal(report.recommendedSettings.contextSize, context);
    assert.equal(report.recommendedSettings.cacheTypeK, preference === "maximum" ? "f16" : "q8_0");
    assert.equal(report.models[0].settings.contextSize, undefined);
  }
  assert.equal((await run({})).preference, "balanced");
  for (const value of ["bad", "constructor", null, ["fast"]]) assert.equal(validSettings({ preference: value }), false);
});

test("Balanced protects against a large quality drop and keeps the saved backend unless overridden", async () => {
  const weaker = pair("weak", 1000, [1, 0, 1, 0]);
  const models = [...weaker, ...large()];
  const saved = { "large.gguf": { preferredBackend: "cpu" } };
  const report = await run({}, { models, saved });
  assert.equal(report.recommendation, "large.gguf");
  assert.equal(report.recommendationReason, "qualityBand");
  assert.equal(report.recommendedSettings.preferredBackend, "cpu");
  const auto = await run({ preferredBackend: "auto" }, { models, saved });
  assert.equal(auto.recommendedSettings.preferredBackend, "vulkan");
});

test("unreviewed, failed and unverified models give distinct reasons and never win", async () => {
  const models = [...pair("unknown", 500, [2, null, 2, 2]), ...pair("miss", 500, [2, 2, 0, 2]), ...small()];
  models[3].identity = "catalog";
  models[2].eligibility = eligibility(models[2], true, models[3]);
  const report = await run({}, { models });
  assert.deepEqual(report.models.map(row => row.excluded), ["untested", "quality-floor", "verification-required"]);
  assert.equal(report.recommendationReason, "verification-required");
  assert.equal(report.recommendedSettings, null);
  const [vision, projector] = large();
  vision.catalog.quality.vision = null;
  assert.equal((await run({}, { models: [vision, projector] })).models[0].excluded, "vision-review");
  assert.equal((await run({}, { models: [vision] })).models[0].reason, "missing-projector");
});

test("projector memory and low available VRAM lead to a checked partial offload or CPU fallback", async () => {
  const overrides = { models: large(), snapshot: { ...snapshot, vramFreeMiB: 5000 } };
  const partial = await run({}, overrides);
  assert.equal(partial.models[0].fit, "unlikely");
  assert.equal(partial.recommendedSettings.gpuLayers, 16);
  assert.equal(partial.models[0].configuration.vram.required, 3806);
  assert.equal((await run({ gpuLayers: -1, preferredBackend: "vulkan" }, overrides)).recommendation, null);
  const fallback = await run({ gpuLayers: -1 }, overrides);
  assert.equal(fallback.recommendedSettings.preferredBackend, "cpu");
  assert.equal(fallback.recommendedSettings.gpuLayers, 0);
  assert.equal((await run({ preferredBackend: "cuda" }, overrides)).recommendation, null);
});

test("stale GPU readings permit CPU estimates only, respecting manual choices and trained context", async () => {
  const stale = { ...snapshot, time: time + 20000 };
  const settings = { contextSize: 2048, batchSize: 256, cacheTypeK: "f16", cacheTypeV: "q8_0" };
  const { recommendedSettings } = await run(settings, { snapshot: stale });
  assert.equal(recommendedSettings.preferredBackend, "cpu");
  for (const key of Object.keys(settings)) assert.equal(recommendedSettings[key], settings[key]);
  assert.equal((await run({ ...settings, preferredBackend: "vulkan" }, { snapshot: stale })).recommendation, null);
  const models = text();
  models[0].metadata.contextLength = 4096;
  assert.equal((await run({ preference: "maximum" }, { models })).recommendedSettings.contextSize, 4096);
  assert.equal((await run({ contextSize: 8192 }, { models })).recommendation, null);
});

test("reduce buffers or cache precision only when a new estimate fits", async () => {
  for (const key of ["batchSize", "cacheTypeK", "contextSize"]) {
    const desired = { batchSize: 128, cacheTypeK: "q4_0", contextSize: 2048 };
    const result = await run({ preference: "fast", preferredBackend: "cpu" }, {
      candidates: [cpu], models: text(),
      probe: async (_, backend, input) => ({ pools: parseFit(input[key] === desired[key] ?
        "Host 4400 200 50" : "Host 4400 12000 50") }),
    });
    assert.equal(result.recommendedSettings[key], desired[key]);
  }
});

test("no recommendations during an active session or after cancellation", async () => {
  const busy = await run({}, { snapshot: { ...snapshot, activeModel: "other" } });
  assert.equal(busy.recommendationReason, "worker-active");
  assert.deepEqual(busy.ranking, []);
  const cancelled = await run({}, { signal: AbortSignal.abort(), probe: () => assert.fail() });
  assert.equal(cancelled.recommendationReason, "cancelled");
  assert.equal(cancelled.recommendation, null);
});

test("first launch estimates catalog pairs but requires verification before automatic start", async () => {
  const [model, projector] = small();
  model.identity = projector.identity = "catalog";
  model.eligibility = eligibility(model, true, projector);
  const report = await run({}, { models: [model, projector] });
  assert.deepEqual(report.startupRanking, [model.filename]);
  assert.equal(report.recommendation, null);
  assert.equal(report.models[0].pendingVerification, true);
  assert.ok(report.models[0].startupSettings.contextSize);
  const { checkSelection } = require("../server/model-eligibility.cjs");
  assert.throws(() => checkSelection(model, { automatic: true }), /ineligible/);
  projector.catalog.status = "restricted";
  assert.deepEqual((await run({}, { models: [model, projector] })).startupRanking, []);
});
