const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadCatalog } = require("../server/model-catalog.cjs");
const { protection, annotateInventory, checkTextFile, publishFile } = require("../server/model-protection.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-protection-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "Text");
  fs.mkdirSync(dir);
  const catalog = path.join(root, "models.json");
  const models = ["Chat", "Projector"].map((name, index) => ({
    id: name, name, file: name + ".gguf", sha256: String(index).repeat(64),
    status: "testing", category: index ? "projector" : "general", included: !index,
  }));
  models[0].companions = { visionProjector: models[1].sha256 };
  fs.writeFileSync(catalog, JSON.stringify({ version: 1, models }));
  return { dir, catalog };
}

test("missing and stale packaged names and paired projectors remain reserved", t => {
  const { dir } = fixture(t);
  const policy = protection(loadCatalog(dir));
  assert.equal(policy.warning, "");
  const rows = [];
  annotateInventory(rows, policy);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].packaged && rows[0].missing);
  for (const filename of ["CHAT.GGUF", "projector.gguf"]) {
    assert.throws(() => checkTextFile(dir, filename), /reserved/);
    fs.writeFileSync(path.join(dir, filename), "changed");
    assert.throws(() => checkTextFile(dir, filename, true), /reserved/);
  }
  const changed = [{ filename: "CHAT.GGUF" }, { filename: "projector.gguf" }];
  annotateInventory(changed, policy);
  assert.equal(changed.length, 2);
  assert.ok(changed[0].changed && changed[0].packaged && !changed[0].catalog);
  assert.ok(changed[1].isProjector);
});

test("catalog loss prevents removal while preserving discovery and collision checks", t => {
  const { dir, catalog } = fixture(t);
  fs.writeFileSync(path.join(dir, "extra.gguf"), "user");
  assert.equal(checkTextFile(dir, "EXTRA.gguf", true), "extra.gguf");
  assert.throws(() => checkTextFile(dir, "Extra.gguf"), /already exists/);
  fs.unlinkSync(catalog);
  assert.throws(() => checkTextFile(dir, "extra.gguf", true), /catalog/);
  fs.writeFileSync(catalog, "{");
  assert.throws(() => checkTextFile(dir, "extra.gguf", true), /catalog/);
  assert.throws(() => checkTextFile(dir, "extra.gguf"), /already exists/);
});

test("a competing transfer cannot replace a completed file", t => {
  const { dir } = fixture(t);
  const destination = path.join(dir, "extra.gguf");
  const first = destination + ".first.part";
  const second = destination + ".second.part";
  fs.writeFileSync(first, "first");
  fs.writeFileSync(second, "second");
  publishFile(first, destination);
  assert.throws(() => publishFile(second, destination), /already exists/);
  assert.equal(fs.readFileSync(destination, "utf8"), "first");
  assert.equal(fs.readFileSync(second, "utf8"), "second");
});
