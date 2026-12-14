const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { modelFiles, verifyFiles } = require("../server/model-integrity.cjs");
const { publicSource } = require("../server/model-catalog.cjs");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const models = ["chat.gguf", "vision.gguf"].map((filename, i) => {
    fs.writeFileSync(path.join(dir, filename), filename);
    return { filename, isProjector: !!i, sizeBytes: filename.length };
  });
  const catalog = new Map(models.map(({ filename }) => [filename, {
    file: filename, sha256: crypto.createHash("sha256").update(filename).digest("hex"),
  }]));
  catalog.get("chat.gguf").companions = { visionProjector: catalog.get("vision.gguf").sha256 };
  return { dir, models, catalog };
}

const verify = (dir, files) => verifyFiles(dir, files, new AbortController().signal, () => {});

test("both model and projector must match, including when cached metadata was invalidated", async t => {
  const { dir, models, catalog } = fixture(t);
  const files = modelFiles(models[0], models, catalog);
  assert.deepEqual((await verify(dir, files)).map(r => r.status), ["match", "match"]);
  fs.writeFileSync(path.join(dir, "vision.gguf"), "broken.gguf");
  assert.deepEqual((await verify(dir, files)).map(r => r.status), ["match", "mismatch"]);
  const missing = modelFiles(models[0], [models[0]], catalog);
  assert.deepEqual((await verify(dir, missing)).map(r => r.status), ["match", "missing"]);
});

test("a local file without a baseline receives a digest only, external links are skipped", async t => {
  const { dir, models } = fixture(t);
  const files = modelFiles(models[0], models, new Map());
  const [result] = await verify(dir, files);
  assert.equal(result.status, "untracked");
  assert.match(result.actual, /^[a-f0-9]{64}$/);
  assert.equal((await verify(dir, [{ ...files[0], linked: true }]))[0].status, "linked");
  const progress = [];
  await verifyFiles(dir, [files[0], { ...models[1], linked: true }], new AbortController().signal,
    event => progress.push(event));
  assert.equal(progress[0].total, files[0].sizeBytes);
  await assert.rejects(verify(dir, [{ filename: "../other.gguf" }]), /Invalid/);
});

test("verification stops on cancellation and rejects a file changed mid-read", async t => {
  const { dir, models, catalog } = fixture(t);
  const files = modelFiles(models[0], models, catalog);
  const controller = new AbortController();
  await assert.rejects(verifyFiles(dir, files, controller.signal, () => controller.abort()), { name: "AbortError" });
  await assert.rejects(verifyFiles(dir, files, new AbortController().signal, () => {
    fs.appendFileSync(path.join(dir, "chat.gguf"), "x");
  }), /changed/);
});

test("only clean public Hugging Face coordinates leave the catalog", () => {
  const url = "https://huggingface.co/example/model";
  assert.deepEqual(publicSource({ url, license: "MIT", notes: "private" }), { url, license: "MIT", provider: "example" });
  for (const value of [url + "?token=secret", "https://user@huggingface.co/a/b", "file:///C:/private", "javascript:alert(1)"]) {
    assert.equal(publicSource({ url: value }), undefined);
  }
});
