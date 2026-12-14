const { test } = require("node:test");
const assert = require("node:assert/strict");
const helpers = import("../../app/frontend/src/services/chatModels.js");

test("chat labels prefer reviewed names, then metadata, then the file", async () => {
  const { modelName } = await helpers;
  const model = { filename: "one.gguf" };
  assert.equal(modelName(model), "one");
  model.metadata = { name: "Two" };
  assert.equal(modelName(model), "Two");
  model.catalog = { name: "Three" };
  assert.equal(modelName(model), "Three");
  assert.equal(modelName(null), "Select model");
});

test("a verified vision rating alone cannot advertise an absent projector", async () => {
  const { modelDetails } = await helpers;
  const model = { capabilities: { vision: "verified", thinking: "unknown" }, catalog: { visionProjector: "hash" } };
  assert.equal(modelDetails(model), "Projector missing");
  model.visionAvailable = true;
  model.capabilities.thinking = "detected";
  assert.equal(modelDetails(model), "Images · Think");
});

test("normal switches are immediate, restrictions and compatibility risks require review", async () => {
  const { switchWarnings } = await helpers;
  const model = { metadata: { contextLength: 4096 }, catalog: { status: "restricted", description: "Test only" } };
  const warnings = switchWarnings(model, { tokens: 4000, contextSize: 8192, images: true });
  assert.equal(warnings.length, 3);
  assert.ok(warnings.includes("Test only"));
  assert.deepEqual(switchWarnings({ visionAvailable: true }, { tokens: 128, images: true }), []);
  assert.equal(switchWarnings({}, { tokens: 2000, contextSize: 2048 }).length, 1);
});

test("a text-only turn omits images without mutating the original chat", async () => {
  const { historyForModel } = await helpers;
  const messages = [{ role: "user", content: [{type: "text", text: "Read this"}, {type: "image_url", image_url: {url: "data:image/png"}}] }];
  assert.equal(historyForModel(messages, false)[0].content, "Read this\n[Image omitted]");
  assert.equal(historyForModel(messages, true)[0].content[1].image_url.url, "data:image/png");
});
