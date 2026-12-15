const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLlamaDeviceList, parseLlamaDeviceMemory } = require("../server/hardware.cjs");
const { createRecommender } = require("../server/llmfit.cjs");

test("backend and telemetry prefer the Radeon over a larger shared pool", () => {
  const output = [
    "Vulkan1: Intel(R) UHD Graphics 770 (16285 MiB, 15517 MiB free)",
    "Vulkan0: AMD Radeon RX 6700 XT (12272 MiB, 11474 MiB free)",
    "Vulkan2: Microsoft Remote Display Adapter (32768 MiB)",
  ].join("\n");
  const devices = parseLlamaDeviceList(output);
  assert.deepEqual(devices.map(d => [d.id, d.memory_kind]), [["Vulkan0", "likely_dedicated"], ["Vulkan1", "likely_shared"]]);
  const sample = parseLlamaDeviceMemory(output);
  assert.equal(sample.gpu_name, devices[0].name);
  assert.equal(sample.vram_total_gb, 11.98);
  assert.equal(sample.vram_used_gb, 0.78);
  assert.equal(sample.vram_free_gb, 11.21);
  assert.ok(Date.parse(sample.sampled_at));
});

test("absent or impossible memory readings differ from a full or empty device", () => {
  assert.equal(parseLlamaDeviceMemory("Available devices: (none)"), null);
  assert.equal(parseLlamaDeviceMemory("CUDA0: GPU (1024 MiB)").vram_used_gb, null);
  assert.equal(parseLlamaDeviceMemory("SYCL0: GPU (1024 MiB, 1025 MiB free)").vram_used_gb, null);
  assert.equal(parseLlamaDeviceMemory("ROCm0: GPU (1024 MiB, 0 MiB free)").vram_used_gb, 1);
  assert.equal(parseLlamaDeviceMemory("HIP0: GPU (1024 MiB, 1024 MiB free)").vram_used_gb, 0);
});

test("llmfit coalesces requests, bounds concurrency and caches successful results", async () => {
  let calls = 0;
  const recommend = createRecommender(".", async (file, args) => {
    calls++;
    assert.match(file, /llmfit(?:\.exe)?$/);
    assert.deepEqual(args, ["recommend", "--json", "--limit", "10", "--use-case", "chat", "--force-runtime", "llamacpp"]);
    return { stdout: JSON.stringify({ system: { gpu_available_gb: null }, models: [] }) };
  });
  const [a,b,c] = await Promise.all([recommend("chat",10), recommend("chat",10), recommend("coding",10)]);
  assert.equal(a.source, "llmfit");
  assert.equal(b, a);
  assert.equal(c.reason, "busy");
  assert.equal(await recommend("chat",10), a);
  assert.equal(calls, 1);
});

test("llmfit failures do not yield recommendations", async () => {
  for (const [reason, run] of [
    ["missing", async () => { throw { code: "ENOENT" }; }],
    ["timeout", async () => { throw { killed: true }; }],
    ["invalid-output", async () => ({ stdout: "bad" })],
    ["invalid-output", async () => ({ stdout: "{}" })],
  ]) {
    const recommend = createRecommender(".", run);
    assert.deepEqual(await recommend("chat", 10), { source: "fallback", reason, recommendations: null });
    assert.equal((await recommend("--help", 1)).reason, "invalid-request");
  }
});
