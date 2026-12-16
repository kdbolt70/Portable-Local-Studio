const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { parseFit, createFitProbe } = require("../server/fit-probe.cjs");
const { validSettings, orderBackends, assess, evaluateLibrary } = require("../server/model-fit.cjs");

const time = Date.now();
const snapshot = { time, ramFreeMiB: 8192, gpuName: "Radeon", vramFreeMiB: 8192,
  vramSampledAt: new Date(time).toISOString() };
const device = { id: "Vulkan0", name: "Radeon", vram_gb: 12, memory_kind: "likely_dedicated" };
const vulkan = { key: "vulkan", devices: [device] };
const cpu = { key: "cpu", devices: [] };
const pools = parseFit("Vulkan0 4185 272 286 \r\nHost 281 0 36 \r\n");
const quality = { suite: "smoke-v1", chat: 1, reasoning: 2, retrieval: 2, coding: 1, vision: null };
const chat = { filename: "chat.gguf", sizeBytes: 4400 * 2 ** 20,
  catalog: { category: "general", id: "chat", included: true, status: "testing", quality },
  capabilities: { chat: "verified" },
  eligibility: { manual: true, recommend: true }, metadata: { blockCount: 32 } };
const options = {
  settings: { contextSize: 8192, gpuLayers: -1 }, models: [chat], saved: {}, candidates: [vulkan, cpu],
  resolve: (_, settings) => settings, signal: new AbortController().signal, snapshot,
  probe: async () => ({ pools }),
};

test("accept only settings supported in a fit preview", () => {
  assert.ok(validSettings({}));
  assert.ok(validSettings({ preferredBackend: "cpu", contextSize: 0, gpuLayers: -1, cacheTypeK: "q8_0", flashAttn: false }));
  for (const settings of [null, [], { contextSize: 1 }, { gpuLayers: 0.5 }, { contextSize: "8192" },
    { __loadProfile: {} }, { model: "a.gguf" }, { automatic: true }, { cacheTypeV: "--help" },
    { preferredBackend: "fake" }, { vramFreeMiB: 99999 }]) assert.equal(validSettings(settings), false);
});

test("draft preview resolves a single inventory model with its projector and skips ranking", async () => {
  const settings = { ...options.settings, previewFilename: chat.filename, mlock: true };
  assert.ok(validSettings(settings));
  for (const previewFilename of ["", "../chat.gguf", "C:\\chat.gguf", 42, "chat.txt"])
    assert.equal(validSettings({ previewFilename }), false);
  const vision = { ...chat, catalog: { ...chat.catalog, visionProjector: "digest" } };
  const projector = { filename: "vision.gguf", isProjector: true, sizeBytes: 128 * 2 ** 20, catalog: { sha256: "digest" } };
  let calls = 0;
  const input = { ...options, settings, models: [{ ...chat, filename: "other.gguf" }, vision, projector],
    probe: async (model, backend, effective) => {
      calls++;
      assert.equal(model, vision);
      assert.deepEqual(effective, { ...options.settings, mlock: true });
      return { pools };
    } };
  const report = await evaluateLibrary(input);
  assert.equal(report.models.length, 1);
  assert.equal(report.models[0].projectorMiB, 128);
  assert.equal(report.models[0].configuration, undefined);
  assert.equal(report.recommendation, null);
  assert.deepEqual(report.ranking, []);
  for (const previewFilename of ["gone.gguf", projector.filename]) {
    const missing = await evaluateLibrary({ ...input, settings: { previewFilename } });
    assert.deepEqual(missing.models, []);
  }
  assert.equal(calls, 1);
});

test("preview tests a representable layer count and avoids advice under worker pressure", async () => {
  const input = { ...options, models: [{ ...chat, metadata: { blockCount: 120 } }],
    settings: { ...options.settings, previewFilename: chat.filename },
    probe: async (_, backend, settings) => settings.gpuLayers === 49 ? { pools } :
      { pools: parseFit("Vulkan0 8100 300 200\nHost 300 0 20") } };
  const report = await evaluateLibrary(input);
  assert.deepEqual(report.models[0].suggestion, { gpuLayers: 49 });
  const active = await evaluateLibrary({ ...input, snapshot: { ...snapshot, activeModel: "other.gguf" } });
  assert.equal(active.models[0].reason, "worker-active");
  assert.equal(active.models[0].suggestion, undefined);
});

test("saved backend hints yield to explicit preferences, including Auto", () => {
  const candidates = [vulkan, cpu];
  assert.equal(orderBackends(candidates, undefined, "cpu")[0], cpu);
  assert.equal(orderBackends(candidates, "auto", "cpu")[0], vulkan);
  assert.equal(orderBackends(candidates, "vulkan", "cpu")[0], vulkan);
  assert.equal(orderBackends(candidates, "cuda")[0], vulkan);
  assert.deepEqual(candidates, [vulkan, cpu]);
});

test("native fit parser rejects incomplete, malformed or ambiguous pools", () => {
  assert.equal(pools[0].total, 4743);
  assert.equal(pools[1].total, 317);
  for (const bad of ["", "Host 1 1", "Vulkan0 12 23 34", "Host 0 0 0", "Host 1 2 3\nHost 4 5 6",
    "Host -1 2 3", "Host 1 2 3\nGPU? 4 5 6"]) assert.equal(parseFit(bad), null);
});

test("cache only successful offline estimates for the same artifact and effective settings", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-fit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const backend = { ...cpu, portable: true, detected: true, path: path.join(dir, "llama-server") };
  const tool = path.join(dir, process.platform === "win32" ? "llama-fit-params.exe" : "llama-fit-params");
  const file = path.join(dir, chat.filename);
  const model = { ...chat, sizeBytes: 4 };
  fs.writeFileSync(file, "GGUF");
  fs.writeFileSync(tool, "");
  let calls = 0;
  const run = createFitProbe(dir, async (executable, args) => {
    calls++;
    assert.equal(executable, tool);
    assert.deepEqual(args.slice(0, 5), ["--offline", "--fit-print", "on", "--model", file]);
    return { stdout: calls === 1 ? "bad" : "Host 400 30 310" };
  });
  const settings = { contextSize: 4096, gpuLayers: 0, cacheTypeK: "f16", cacheTypeV: "f16", batchSize: 512, ubatchSize: 512 };
  assert.equal((await run(model, backend, settings)).error, "unknown-format");
  for (let i = 0; i < 2; i++) assert.equal((await run(model, backend, settings)).pools[0].total, 740);
  assert.equal(calls, 2);
  await run(model, backend, { ...settings, contextSize: 8192 });
  fs.utimesSync(file, new Date(1000), new Date(1000));
  await run(model, backend, settings);
  assert.equal(calls, 4);
  fs.appendFileSync(file, "x");
  assert.equal((await run(model, backend, settings)).error, "file-changed");
});

test("CPU-only works without GPU telemetry, including exact reserve boundary", () => {
  const result = free => assess(parseFit("Host 4000 50 46"), cpu, { ramFreeMiB: free });
  assert.equal(result(5120).fit, "fits");
  assert.equal(result(5119).fit, "tight");
  assert.equal(result(4096).fit, "tight");
  assert.equal(result(4095).fit, "unlikely");
  assert.equal(result(null).fit, "unknown");
});

test("short CPU weight estimates cannot make a large model appear to fit", () => {
  const result = assess(parseFit("Host 2504 340 350"), cpu, snapshot, 0, 8585);
  assert.equal(result.extraHostMiB, 6081);
  assert.equal(result.ram.required, 9275);
  assert.equal(result.fit, "unlikely");
  assert.equal(assess(pools, vulkan, snapshot, 0, 4476).extraHostMiB, 10);
});

test("GPU memory must be fresh and match the device with native allocations", () => {
  for (const change of [{ gpuName: "Other" }, { vramFreeMiB: null }, { vramFreeMiB: 20000 },
    { vramSampledAt: null }, { time: time + 15001 }, { time: time - 1 }]) {
    assert.equal(assess(pools, vulkan, { ...snapshot, ...change }).fit, "unknown");
  }
  assert.equal(assess(pools, vulkan, { ...snapshot, vramFreeMiB: 0 }).fit, "unlikely");
  assert.equal(assess([...pools, { id: "Vulkan1", total: 5 }], vulkan, snapshot).fit, "unknown");
  assert.equal(assess(pools, { devices: [device, { ...device, id: "Vulkan1" }] }, snapshot).fit, "unknown");
  assert.equal(assess(pools, vulkan, { ...snapshot, vramFreeMiB: 0, activeModel: "active" }).reason, "worker-active");
});

test("shared memory has one physical budget, the projector is counted once", () => {
  const shared = { devices: [{ ...device, memory_kind: "likely_shared" }] };
  const limits = { ...snapshot, ramFreeMiB: 5100 };
  assert.equal(assess(pools, vulkan, limits, 100).fit, "fits");
  const fit = assess(pools, shared, limits, 100);
  assert.equal(fit.ram.required, 5160);
  assert.equal(fit.vram.required, 4843);
  assert.equal(fit.fit, "unlikely");
});

test("respect verification, warnings and specialist status, never probe standalone projectors", async () => {
  const seen = [];
  const report = await evaluateLibrary({ ...options, models: [
    { ...chat, eligibility: { manual: true, recommend: false } },
    { ...chat, filename: "coder", catalog: { category: "coding" } },
    { ...chat, filename: "changed", changed: true },
    { ...chat, filename: "restricted", catalog: { status: "restricted" } },
    { ...chat, filename: "missing", eligibility: { manual: false } },
    { isProjector: true },
  ], probe: async model => { seen.push(model.filename); return { pools }; } });
  assert.deepEqual(seen, ["chat.gguf", "coder"]);
  assert.equal(report.recommendation, null);
  assert.equal(report.models.length, 5);
  assert.equal(report.models[0].fit, "fits");
});

test("resolve the catalog projector and withhold a winner for approximate vision cost", async () => {
  const vision = { ...chat, catalog: { ...chat.catalog, visionProjector: "digest" } };
  const projector = { isProjector: true, sizeBytes: 167.5 * 2 ** 20, catalog: { sha256: "digest" } };
  const result = await evaluateLibrary({ ...options, models: [vision, projector] });
  assert.equal(result.models[0].projectorMiB, 168);
  assert.equal(result.models[0].vram.required, 4911);
  assert.equal(result.recommendation, null);
  const missing = await evaluateLibrary({ ...options, models: [vision] });
  assert.equal(missing.models[0].reason, "missing-projector");
});

test("an alternative is offered only after another estimate fits", async () => {
  for (const target of ["context", "layers", "cpu", "none"]) {
    const report = await evaluateLibrary({ ...options, settings: { ...options.settings, preferredBackend: "vulkan" },
      probe: async (_, backend, settings) => {
        if (target === "context" && settings.contextSize === 4096 || target === "layers" && settings.gpuLayers === 16) return { pools };
        if (backend === cpu) return target === "cpu" ? { pools: parseFit("Host 4500 200 200") } : { error: "probe-failed" };
        return { pools: parseFit("Vulkan0 8100 300 200\nHost 300 0 20") };
      } });
    assert.equal(report.models[0].fit, "unlikely");
    assert.equal(report.recommendation, null);
    assert.deepEqual(report.models[0].suggestion, {
      context: { contextSize: 4096 }, layers: { gpuLayers: 16 }, cpu: { preferredBackend: "cpu", contextSize: 2048 },
    }[target]);
  }
});

test("one eligible winner, stable tie break, no winner with an active worker or absent probe", async () => {
  const { recommendation } = await evaluateLibrary(options);
  assert.equal(recommendation, "chat.gguf");
  const alternative = { ...chat, filename: "a.gguf", catalog: { ...chat.catalog, id: "a" } };
  for (const pair of [[chat, alternative], [alternative, chat]]) {
    assert.equal((await evaluateLibrary({ ...options, models: pair })).recommendation, "a.gguf");
  }
  assert.equal((await evaluateLibrary({ ...options, snapshot: { ...snapshot, activeModel: "other" } })).recommendation, null);
  const result = await evaluateLibrary({ ...options, probe: async () => ({ error: "tool-unavailable" }) });
  assert.equal(result.models[0].fit, "unknown");
  assert.equal(result.recommendation, null);
  assert.equal((await createFitProbe(".")(chat, { portable: false })).error, "unsupported-backend");
});
