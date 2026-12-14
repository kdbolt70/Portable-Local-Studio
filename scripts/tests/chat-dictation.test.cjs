const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = import("../../app/frontend/src/utils/dictation.js");

test("Pepper keeps chat dictation independently of hidden standalone tools", async () => {
  const { features, enabledScreen } = await import("../../app/frontend/src/features.js");
  assert.ok(features.chatDictation);
  for (const screen of ["image", "generator", "speech", "tts"]) assert.equal(enabledScreen(screen), false);
  for (const screen of ["chat", "models", "text", "settings", "appearance"]) assert.ok(enabledScreen(screen));
});

test("dictation favors the packaged English model and skips missing weights", async () => {
  const { chooseSpeechModel } = await helpers;
  const base = { id: "base.en", installed: true, sizeBytes: 100 };
  const other = { id: "tiny", installed: true, sizeBytes: 60 };
  assert.equal(chooseSpeechModel([other, base]), base);
  assert.equal(chooseSpeechModel([other, { ...base, missing: true }]), other);
  assert.equal(chooseSpeechModel([{ ...base, installed: false }, { ...other, sizeBytes: 0 }]), undefined);
});

test("dictation appends without replacing a typed draft or its line breaks", async () => {
  const { appendDictation } = await helpers;
  assert.equal(appendDictation("Keep this", " hello\n world "), "Keep this hello world");
  assert.equal(appendDictation("Heading\n", " One"), "Heading\nOne");
  assert.equal(appendDictation("", "One"), "One");
});

test("silent and short recordings are discarded before transcription", async () => {
  const { hasSound } = await helpers;
  const { encodeWavPcm16 } = await import("../../app/frontend/src/utils/audio.js");
  assert.equal(await hasSound(encodeWavPcm16(new Float32Array(16000))), false);
  assert.equal(await hasSound(encodeWavPcm16(new Float32Array(3000).fill(0.2))), false);
  assert.equal(await hasSound(encodeWavPcm16(new Float32Array(16000).fill(-0.1))), true);
});
