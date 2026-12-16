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
