const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { choiceFor, readChoice, resolveChoice, saveChoice } = require("../server/model-preference.cjs");

test("a portable choice follows a reviewed rename and rejects a replaced or unavailable file", () => {
  const model = { filename: "one.gguf", catalog: { name: "One", sha256: "a".repeat(64) } };
  const choice = choiceFor(model);
  assert.equal(resolveChoice(choice, [{ ...model, filename: "renamed.gguf" }]).filename, "renamed.gguf");
  for (const change of [{ catalog: null }, { changed: true }, { linkedFrom: "external" },
    { missing: true }, { isProjector: true }, { catalog: { sha256: "b".repeat(64) } }]) {
    assert.equal(resolveChoice(choice, [{ ...model, ...change }]).filename, null);
  }
});

test("manual unload retains a local model identity without machine settings", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "choice-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "Data", "Studio", "model-preference.json");
  assert.equal(readChoice(file), null);
  const choice = choiceFor({ filename: "personal.gguf", gpuLayers: 42 });
  assert.equal(saveChoice(file, choice), "");
  assert.equal(saveChoice(file, { ...choice, unloaded: true }), "");
  const saved = readChoice(file);
  assert.equal(saved.gpuLayers, undefined);
  assert.deepEqual(resolveChoice(saved, [{ filename: "Personal.gguf" }]),
    { filename: "Personal.gguf", name: "personal.gguf", unloaded: true });
  fs.writeFileSync(file, "{");
  assert.equal(readChoice(file), null);
  assert.ok(saveChoice(root, choice));
});

test("CPU recovery requires confirmation and runs at most once", async () => {
  const { loadSelection } = await import("../../app/frontend/src/services/chatModels.js");
  const failure = Object.assign(Error("Load failed"), { code: "CPU_RETRY_AVAILABLE" });
  const calls = [];
  const start = async (name, options) => { calls.push(options); throw failure; };
  assert.equal(await loadSelection(start, "model", {}, async () => false), null);
  assert.equal(calls.length, 1);
  await assert.rejects(loadSelection(start, "model", {}, async () => true), failure);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], { rememberSelection: true, cpuRetry: true });
  await assert.rejects(loadSelection(async () => { throw Error("Missing"); }, "model", {}, assert.fail), /Missing/);
});

test("loading preferences isolate hosts and opt-out clears the saved choice", t => {
  const { hostPreferences } = require("../server/model-preference.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-choice-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = hostPreferences(root, "first");
  const manual = choiceFor({ filename: "chat.gguf" });
  assert.deepEqual(a.options, { mode: "needed", minutes: 0, remember: true, fallback: true });
  assert.equal(a.select(manual), "");
  assert.equal(a.configure({ mode: "manual", minutes: 15, fallback: false }), "");
  const b = hostPreferences(root, "second");
  assert.equal(b.choice, null);
  assert.equal(b.options.mode, "needed");
  assert.deepEqual(hostPreferences(root, "first").choice, manual);
  assert.deepEqual(hostPreferences(root, "first").options, a.options);
  assert.equal(a.configure({ remember: false, mode: "preload", minutes: -1 }), "");
  assert.equal(a.options.minutes, 0);
  assert.deepEqual(a.choice, manual);
  assert.equal(hostPreferences(root, "first").choice, null);
  assert.equal(hostPreferences(root, "first").options.mode, "preload");
});
