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
  const model = { metadata: { contextLength: 4096 }, eligibility: { warning: "Test only" } };
  const warnings = switchWarnings(model, { tokens: 4000, contextSize: 8192, images: true });
  assert.equal(warnings.length, 3);
  assert.ok(warnings.includes("Test only"));
  assert.deepEqual(switchWarnings({ visionAvailable: true }, { tokens: 128, images: true }), []);
  assert.equal(switchWarnings({}, { tokens: 2000, contextSize: 2048 }).length, 1);
});

test("switching model capabilities preserves both sides of the previous turn in the next request", async t => {
  const { historyForModel } = await helpers;
  const { streamChatWithLlm } = await import("../../app/frontend/src/services/api.js");
  const thread = [{ role: "user", content: "Remember maple." }, { role: "assistant", content: "OK." }];
  const followUp = { role: "user", content: "What word?" };
  t.mock.method(global, "fetch", async (_, options) => {
    assert.deepEqual(JSON.parse(options.body).messages, [...thread, followUp]);
    return new Response('data: {"choices":[{"delta":{"content":"maple"}}]}\n\ndata: [DONE]\n\n');
  });
  for (const vision of [true, false]) {
    await streamChatWithLlm([...historyForModel(thread, vision), followUp]);
  }
});

test("a text-only turn omits images without mutating the original chat", async () => {
  const { historyForModel } = await helpers;
  const messages = [{ role: "user", content: [{type: "text", text: "Read this"}, {type: "image_url", image_url: {url: "data:image/png"}}] }];
  assert.equal(historyForModel(messages, false)[0].content, "Read this\n[Image omitted]");
  assert.equal(historyForModel(messages, true)[0].content[1].image_url.url, "data:image/png");
});

test("packaging and restrictions are independent and search honors local metadata", async () => {
  const { inventoryGroups } = await helpers;
  const shipped = { filename: "one.gguf", catalog: { included: true, status: "restricted", publisher: "Example" } };
  const extra = { filename: "two.gguf", metadata: { name: "Other" }, catalog: { status: "testing" } };
  const models = [extra, shipped, { isProjector: true }];
  assert.deepEqual(inventoryGroups(models, "").map(group => group.items), [[shipped], [extra]]);
  assert.deepEqual(inventoryGroups(models, "EXAMPLE").map(group => group.items), [[shipped], []]);
  assert.deepEqual(inventoryGroups(models, " Other ")[1].items, [extra]);
});

test("badges expose only verified tools and curated coding specialties", async () => {
  const { modelBadges } = await helpers;
  assert.deepEqual(modelBadges({ filename: "coder.gguf", capabilities: { toolCalling: "detected" } }), []);
  assert.deepEqual(modelBadges({ catalog: { category: "coding" }, capabilities: { toolCalling: "verified" } }), ["Tools", "Coding"]);
});

test("both inventory views retain the server warning through normalization", async () => {
  const { normalizeModel } = await import("../../app/frontend/src/services/api.js");
  const { inventoryGroups, switchWarnings } = await helpers;
  const policy = { manual: true, label: "Experimental", warning: "Review this model" };
  const row = normalizeModel(normalizeModel({ filename: "demo.gguf", identity: "verified", eligibility: policy }));
  assert.equal(row.identity, "verified");
  assert.deepEqual(inventoryGroups([row], "experimental")[1].items, [row]);
  assert.deepEqual(switchWarnings(row, {}), [policy.warning]);
});
