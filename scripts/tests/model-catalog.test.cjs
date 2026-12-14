const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readGguf } = require("../server/gguf.cjs");
const { describeModel, loadCatalog, resolveFeatures } = require("../server/model-catalog.cjs");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-"));
const dir = path.join(root, "Text");
fs.mkdirSync(dir);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const str = s => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
const field = (key, s) => Buffer.concat([str(key), u32(8), str(s)]);
function gguf(name, architecture, template) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from("GGUF"), u32(3), u64(0), u64(3),
    field("general.architecture", architecture),
    str("tokenizer.ggml.tokens"), u32(9), u32(8), u64(1), str("x".repeat(4200000)),
    field("tokenizer.chat_template", template),
  ]));
  return file;
}
function describe(file) {
  return { filename: path.basename(file), ...describeModel(file, fs.statSync(file), loadCatalog(dir)) };
}
test("metadata after a large vocabulary controls Think regardless of the name", () => {
  const model = describe(gguf("plain.gguf", "qwen3", "{% if enable_thinking %}...{% endif %}"));
  assert.equal(resolveFeatures(model, []).supportsThinking, true);
  assert.equal(JSON.stringify(model).includes("enable_thinking"), false);
  const plain = describe(gguf("mmproj-think-qwen3.gguf", "llama", "{{ messages }}"));
  assert.equal(plain.isProjector, false);
  assert.equal(resolveFeatures(plain, []).supportsThinking, false);
  assert.equal(describe(gguf("other.gguf", "clip", "")).isProjector, true);
});

test("invalid or stale catalogs fail back to metadata without carrying verification forward", () => {
  const file = gguf("sample.gguf", "llama", "{{ messages }}");
  const stat = fs.statSync(file);
  const entry = { id: "one", name: "One", file: "sample.gguf", status: "testing", sha256: "a".repeat(64),
    sizeBytes: stat.size, mtimeMs: stat.mtimeMs, capabilities: { chat: "verified" } };
  const catalog = path.join(root, "models.json");
  fs.writeFileSync(catalog, JSON.stringify({ version: 1, models: [entry] }));
  assert.equal(describe(file).capabilities.chat, "verified");
  fs.utimesSync(file, new Date(), new Date(100000));
  assert.equal(describe(file).capabilities.chat, "detected");
  fs.writeFileSync(catalog, "{invalid");
  assert.equal(describe(file).capabilities.chat, "detected");
});

test("explicit pairing requires the deployed companion even with an override", () => {
  const model = { catalog: { visionProjector: "expected" } };
  const wrong = { filename: "wrong.gguf", isProjector: true, catalog: { sha256: "different" } };
  const right = { ...wrong, filename: "right.gguf", catalog: { sha256: "expected" } };
  assert.equal(resolveFeatures(model, [wrong], wrong.filename).projector, undefined);
  assert.equal(resolveFeatures(model, [wrong, right], wrong.filename).projector, right);
});

test("malformed lengths fail without allocating the declared string", () => {
  const file = path.join(dir, "bad.gguf");
  fs.writeFileSync(file, Buffer.concat([Buffer.from("GGUF"), u32(3), u64(0), u64(1), u64(2n ** 63n)]));
  assert.throws(() => readGguf(file), /Excessive/);
  assert.equal(resolveFeatures(describe(file), []).supportsThinking, false);
});
