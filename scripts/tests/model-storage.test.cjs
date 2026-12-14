const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { modelStorage, textStorage } = require("../server/model-storage.cjs");
const { detectModelKindCached } = require("../server/model-kind.cjs");

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "portable models "));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

test("checkout and portable launch share the same model folders, regardless of cwd", t => {
  const base = sandbox(t);
  const root = path.join(base, "Pepper");
  const storage = path.join(root, "Models");
  fs.mkdirSync(storage, { recursive: true });
  const checkout = path.join(base, "checkout");
  const portable = modelStorage(path.join(root, "Studio"));
  const dev = modelStorage(checkout, root);
  for (const [key, dir] of Object.entries({
    LLM_MODELS: "Text", MODELS: "Image", SPEECH_MODELS: "Speech", TTS_MODELS: "Voice",
    OPENVINO_MODELS: "Image/OpenVINO", TTS_CACHE: "Voice/cache",
  })) {
    assert.equal(portable[key], path.join(storage, dir));
    assert.equal(dev[key], portable[key]);
    assert(fs.statSync(dev[key]).isDirectory());
  }
  assert(!fs.existsSync(checkout));
  fs.renameSync(storage, path.join(root, "unmounted"));
  assert.equal(dev.available(), false);
  assert.throws(() => modelStorage(checkout, root), /unavailable/);
  assert(!fs.existsSync(storage));
});

test("missing drives and relative overrides cannot redirect storage to the checkout", t => {
  const base = sandbox(t);
  assert.throws(() => modelStorage(base, "relative"), /absolute/);
  assert.throws(() => modelStorage(base, path.join(base, "missing")), /unavailable/);
  assert.deepEqual(fs.readdirSync(base), []);
});

test("model detection retries a transient file lock on refresh", t => {
  const file = path.join(sandbox(t), "fixture.gguf");
  fs.writeFileSync(file, "GGUF");
  const open = t.mock.method(fs, "openSync", () => { throw new Error("locked"); });
  assert.equal(detectModelKindCached(file).detail, "unreadable");
  open.mock.restore();
  assert.equal(detectModelKindCached(file).detail, "gguf");
});

test("inventory counts local weights and projectors once and reports space on their volume", t => {
  const dir = sandbox(t);
  const files = [{ sizeBytes: 100 }, { sizeBytes: 20, isProjector: true },
    { sizeBytes: 10, missing: true }, { sizeBytes: 300, linkedFrom: "elsewhere" }];
  const result = textStorage(dir, files);
  assert.equal(result.usedBytes, 120);
  assert.ok(Number.isFinite(result.freeBytes) && result.freeBytes >= 0);
  assert.equal(textStorage(path.join(dir, "missing"), files).freeBytes, null);
});
