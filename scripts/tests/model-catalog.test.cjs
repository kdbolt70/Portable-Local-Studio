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
test("quality scores require the reviewed file and do not expose review notes", () => {
  const file = gguf("rated.gguf", "llama", "{{ messages }}");
  const stat = fs.statSync(file);
  const quality = { suite: "smoke-v1", chat: 2, reasoning: 1, retrieval: 0, coding: 2, vision: null };
  const entry = { file: "rated.gguf", sha256: "d".repeat(64), sizeBytes: stat.size, mtimeMs: stat.mtimeMs,
    quality: { ...quality, notes: "private" } };
  const catalog = new Map([[entry.file, entry]]);
  assert.deepEqual(describeModel(file, stat, catalog).catalog.quality, quality);
  entry.quality.chat = 99;
  assert.equal(describeModel(file, stat, catalog).catalog.quality, undefined);
  entry.quality = quality;
  entry.sizeBytes++;
  assert.equal(describeModel(file, stat, catalog).catalog, null);
});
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

const { eligibility, checkSelection } = require("../server/model-eligibility.cjs");
const { verifyFiles, modelFiles } = require("../server/model-integrity.cjs");

test("a stale review warning survives drift, verification restores identity, and replacements lose it", async () => {
  const file = gguf("test-only.gguf", "llama", "test");
  const bytes = fs.readFileSync(file);
  const entry = { file: "TEST-ONLY.gguf", name: "Example", id: "example", included: true,
    status: "restricted", description: "Review stability", capabilities: { chat: "verified" },
    sizeBytes: bytes.length, mtimeMs: 1, sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex") };
  const save = () => fs.writeFileSync(path.join(root, "models.json"), JSON.stringify({ version: 1, models: [entry] }));
  save();
  const verify = () => verifyFiles(dir, modelFiles(describe(file), [], loadCatalog(dir)), new AbortController().signal, () => {});
  const stale = describe(file);
  assert.equal(stale.catalog, null);
  assert.match(eligibility(stale).warning, /Review stability/);
  assert.equal(eligibility(stale).manual, true);
  await verify();
  const restored = describe(file);
  assert.equal(restored.identity, "verified");
  assert.equal(restored.capabilities.chat, "verified");
  assert.equal(eligibility(restored).label, "Experimental");
  assert.equal(eligibility(restored).benchmark, false);
  fs.utimesSync(file, new Date(), new Date(200000));
  assert.equal(describe(file).identity, "changed");
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(file, bytes);
  entry.mtimeMs = fs.statSync(file).mtimeMs;
  save();
  assert.equal(describe(file).identity, "catalog");
  await verify();
  assert.equal(describe(file).identity, "mismatch");
  assert.equal(describe(file).catalog, null);
  assert.match(eligibility(describe(file)).warning, /Review stability/);
});

test("manual loading, automatic recommendations and unattended benchmarks are independent", () => {
  const verified = { catalog: { included: true, status: "testing" }, identity: "verified", capabilities: { chat: "verified" } };
  assert.equal(eligibility(verified).recommend, true);
  assert.equal(eligibility(verified, true, { isProjector: true }).benchmark, false);
  assert.equal(eligibility(verified, true, { ...verified, isProjector: true }).benchmark, true);
  assert.equal(eligibility({ ...verified, capabilities: {} }).benchmark, true);
  assert.equal(eligibility({ ...verified, capabilities: {} }).recommend, false);
  for (const model of [{}, { ...verified, identity: "catalog" }, { ...verified, changed: true },
    { ...verified, catalog: { included: true, status: "candidate" } },
    { ...verified, catalog: { included: false, status: "approved" } }]) {
    const policy = eligibility(model);
    assert.equal(policy.manual, true);
    assert.equal(policy.benchmark, false);
    assert.equal(policy.recommend, false);
  }
  for (const model of [{ missing: true }, { linkedFrom: "external" }, { isProjector: true }, { invalid: true }]) {
    assert.equal(eligibility(model).manual, false);
  }
  const missingCatalog = eligibility({}, false);
  assert.equal(missingCatalog.manual, true);
  assert.match(missingCatalog.warning, /catalog/);
  const model = { eligibility: eligibility({ ...verified, catalog: { included: true, status: "restricted" } }) };
  assert.throws(() => checkSelection(model, { rememberSelection: true }), /review/);
  const reviewed = { rememberSelection: true, reviewedWarning: model.eligibility.warning };
  checkSelection(model, reviewed);
  checkSelection(model, { ...reviewed, manualBenchmark: true }, true);
  assert.throws(() => checkSelection(model, reviewed, true), /unattended/);
  assert.throws(() => checkSelection(model, { ...reviewed, automatic: true }), /automatic/);
});
