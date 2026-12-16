const test = require("node:test");
const assert = require("node:assert/strict");
const ui = import("../../app/frontend/src/services/modelAdvice.js");
const model = { filename: "chat.gguf", eligibility: { recommend: true } };
const settings = { preferredBackend: "vulkan", gpuLayers: -1, contextSize: 8192 };
const report = { recommendation: model.filename, recommendedSettings: settings };
const row = { fit: "fits", backend: "vulkan", settings };

test("the preview sends only memory settings and filename to the fit endpoint", async t => {
  const { getModelFit } = await import("../../app/frontend/src/services/api.js");
  const controller = new AbortController();
  const input = { previewFilename: model.filename, ...settings, batchSize: 256, ubatchSize: 128,
    cacheTypeK: "q4_0", cacheTypeV: "q4_0", mmap: true, mlock: false, flashAttn: true };
  const fetch = t.mock.method(global, "fetch", async (path, options) => {
    assert.equal(path, "/api/llm/fit");
    assert.equal(options.signal, controller.signal);
    assert.deepEqual(JSON.parse(options.body), input);
    return Response.json({ ok: true, models: [] });
  });
  await getModelFit({ ...input, systemPrompt: "private", temperature: 0.1, automatic: true }, controller.signal);
  assert.equal(fetch.mock.callCount(), 1);
});

test("preview respects explicit choice, then running and previous models", async () => {
  const { previewModel } = await ui;
  const models = ["first", "last", "active", "picked"].map(filename => ({ filename }));
  assert.equal(previewModel(models, "picked", "active", "last"), models[3]);
  assert.equal(previewModel(models, "gone", "active", "last"), models[2]);
  assert.equal(previewModel(models, "", null, "last"), models[1]);
  assert.equal(previewModel([], "", null, "last"), undefined);
});

test("suggested adjustments preserve edits without mutating applied settings", async () => {
  const { draftAdjustment } = await ui;
  const draft = Object.freeze({ ...settings, systemPrompt: "pending", temperature: 0.3, performanceProfile: "high" });
  const suggestion = { preferredBackend: "cpu", contextSize: 2048 };
  const adjustment = draftAdjustment({ fit: "unlikely", suggestion });
  assert.match(adjustment.label, /CPU only.*2K/);
  assert.deepEqual(adjustment.apply(draft), { ...draft, ...suggestion, performanceProfile: "custom" });
  assert.equal(draftAdjustment({ fit: "unknown", suggestion }), null);
  for (const invalid of [{ systemPrompt: "other" }, { gpuLayers: 50 }, { contextSize: 0 }, { ...suggestion, automatic: true }])
    assert.equal(draftAdjustment({ fit: "tight", suggestion: invalid }), null);
});

test("only the verified local winner receives the recommendation badge", async () => {
  const { recommendationFor, badgeFor } = await ui;
  assert.equal(recommendationFor(report, [model]), model);
  assert.equal(badgeFor(model, row, model).kind, "recommended");
  assert.equal(badgeFor(model, row, null).kind, "fits");
  for (const override of [{ missing: true }, { changed: true }, { linkedFrom: "elsewhere" },
    { eligibility: { warning: "Experimental", recommend: false } }]) {
    const blocked = { ...model, ...override };
    assert.equal(recommendationFor(report, [blocked]), null);
    assert.equal(badgeFor(blocked, row, null), null);
  }
  assert.equal(recommendationFor(report, [{ ...model, eligibility: { recommend: false } }]), null);
  assert.equal(recommendationFor({ ...report, snapshot: { activeModel: "other" } }, [model]), null);
});

test("badges explain fit, adjustments and incomplete evidence in words", async () => {
  const { badgeFor, configurationLabel, memoryLabel } = await ui;
  const badge = changes => badgeFor(model, { ...row, ...changes }, null);
  assert.match(badge({}).note, /VULKAN.*8K/);
  assert.match(badge({ fit: "tight", suggestion: { contextSize: 4096 } }).note, /Try 4K/);
  assert.match(badge({ fit: "unlikely", reason: "vram" }).note, /GPU memory/);
  assert.match(badge({ fit: "unknown", reason: "worker-active" }).note, /Unload/);
  assert.equal(badge({ fit: "recommended" }).kind, "unknown");
  assert.equal(badge({ reason: "review-required" }), null);
  assert.match(configurationLabel(settings), /Full offload/);
  assert.equal(memoryLabel(2048), "2.0 GiB");
  assert.equal(memoryLabel(null), "Unknown");
});

test("manual loads bypass fit and suggested options apply only to this launch", async () => {
  const { checkedOptions } = await ui;
  assert.deepEqual(await checkedOptions(null, model.filename, assert.fail), {});
  const request = Object.freeze({ preference: "balanced", contextSize: 0 });
  const options = await checkedOptions({ request, settings }, model.filename, async input => {
    assert.equal(input, request);
    return report;
  });
  assert.deepEqual(options, { ...settings, automatic: true });
  assert.equal(settings.automatic, undefined);
});

test("a new winner, runtime or settings require a fresh user decision", async () => {
  const { checkedOptions } = await ui;
  for (const update of [{ recommendation: "other" }, { snapshot: { activeModel: "other" } },
    { recommendedSettings: null }, { recommendedSettings: { ...settings, contextSize: 4096 } },
    { recommendedSettings: { ...settings, mmap: false } }]) {
    await assert.rejects(checkedOptions({ settings }, model.filename,
      async () => ({ ...report, ...update })), /recommendation changed/);
  }
});

test("startup uses fitted order, skips restricted files and stops after one fallback", async () => {
  const { startPreferred } = await ui;
  const models = ["first", "experimental", "next", "last"].map(filename => ({
    filename, eligibility: { manual: true, recommend: true },
    catalog: { status: filename === "experimental" ? "restricted" : "testing" },
  }));
  const report = { startupRanking: models.map(m => m.filename), models: models.map(({ filename }) => ({
    filename, fit: "fits", configuration: { settings },
  })) };
  const controller = new AbortController();
  const attempts = [];
  const input = { models, report, signal: controller.signal, fallback: true,
    start: async (name, options) => {
      attempts.push([name, options]);
      throw Error("Out of memory");
    } };
  await assert.rejects(startPreferred(input), /memory/);
  assert.deepEqual(attempts.map(([name]) => name), ["first", "next"]);
  assert.deepEqual(attempts[1][1], { ...settings, automatic: true, modelFallback: true });
  attempts.length = 0;
  await assert.rejects(startPreferred({ ...input, fallback: false }));
  await assert.rejects(startPreferred({ ...input, preference: models[2] }));
  await assert.rejects(startPreferred({ ...input, preference: { filename: null } }), /manually/);
  assert.deepEqual(attempts.map(([name]) => name), ["first", "next"]);
  assert.equal(attempts[1][1].automatic, undefined);
  controller.abort();
  await assert.rejects(startPreferred(input), /abort/i);
  assert.equal(attempts.length, 2);
});

test("a saved choice with uncertain fit needs review and cannot use another winner", async () => {
  const { startPreferred } = await ui;
  const manual = { filename: "saved.gguf", eligibility: { manual: true }, identity: "catalog" };
  const saved = { filename: manual.filename, fit: "unknown" };
  const request = { models: [model, manual], preference: manual, fallback: true,
    report: { ranking: [model.filename], models: [saved, { filename: model.filename, configuration: { settings } }] },
    signal: new AbortController().signal,
    start: async (filename, options, verify) => ({ filename, options, verify }) };
  await assert.rejects(startPreferred(request), /manually/);
  saved.startupSettings = settings;
  assert.deepEqual(await startPreferred(request), {
    filename: manual.filename, options: { ...settings, rememberSelection: true }, verify: true,
  });
  manual.eligibility.warning = "Experimental";
  await assert.rejects(startPreferred(request), /manually/);
});

test("saved models can exceed memory estimates without silently changing settings or preloading", async () => {
  const { startPreferred } = await ui;
  const preference = { filename: "large.gguf", identity: "catalog", eligibility: { manual: true } };
  const row = { filename: preference.filename, suggestion: { gpuLayers: 12 } };
  const input = { preference, models: [preference], report: { models: [row] },
    signal: new AbortController().signal, start: async (...args) => args };
  for (const fit of ["tight", "unlikely"]) {
    row.fit = fit;
    assert.equal(await startPreferred({ ...input, preload: true }), null);
    assert.deepEqual(await startPreferred(input), [row.filename, { rememberSelection: true }, true]);
    const adjustment = { filename: row.filename, suggestion: { gpuLayers: 12 } };
    assert.deepEqual(await startPreferred({ ...input, adjustment }), [row.filename,
      { gpuLayers: 12, performanceProfile: "custom", rememberSelection: true }, true]);
    adjustment.suggestion.gpuLayers = 6;
    await assert.rejects(startPreferred({ ...input, adjustment }), /changed/);
  }
  row.configuration = { settings };
  assert.deepEqual(await startPreferred(input), [row.filename, { rememberSelection: true }, true]);
  assert.deepEqual(await startPreferred({ ...input, preload: true }),
    [row.filename, { ...settings, rememberSelection: true }, true]);
  for (const change of [{ missing: true }, { changed: true }, { catalog: { status: "restricted" } },
      { eligibility: { manual: true, warning: "Review" } }]) {
    await assert.rejects(startPreferred({ ...input, models: [{ ...preference, ...change }] }), /manually/);
  }
  await assert.rejects(startPreferred({ ...input, preference: null }), /No reviewed model/);
});
