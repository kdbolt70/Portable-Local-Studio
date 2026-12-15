function isVirtualOrSoftwareGpu(name) {
  const lowercase = String(name || "").toLowerCase();
  return lowercase.includes("virtual desktop") ||
         lowercase.includes("remote display") ||
         lowercase.includes("microsoft basic render") ||
         lowercase.includes("citrix") ||
         lowercase.includes("software rasterizer") ||
         lowercase.includes("virtualbox") ||
         lowercase.includes("vmware");
}

// Name hints never establish a usable memory budget on their own.
function memoryKind(name = "") {
  if (/Intel.*\b(?:UHD|HD Graphics|Iris)\b|Radeon(?:\(TM\))? (?:Graphics|\d{3}M)\b/i.test(name)) return "likely_shared";
  if (/\b(?:GeForce|Quadro|Radeon RX)\b/i.test(name)) return "likely_dedicated";
  return "unknown";
}

const gib = mib => Math.round(mib / 1024 * 100) / 100;

function parseLlamaDeviceList(output) {
  const devices = [];
  const pattern = /\b(CUDA|Vulkan|SYCL|HIP|ROCm)(\d*)\s*:\s*(.+?)\s+\(([\d.]+)\s+MiB(?:,\s*([\d.]+)\s+MiB free)?\)/gi;
  for (const [, type, index, rawName, capacity, available] of (output || "").matchAll(pattern)) {
    const name = rawName.trim();
    const total = Number(capacity);
    const free = Number(available);
    if (!Number.isFinite(total) || total <= 0 || isVirtualOrSoftwareGpu(name)) continue;
    const validFree = free >= 0 && free <= total;
    devices.push({
      id: type + index, type, name, memory_kind: memoryKind(name),
      vram_gb: gib(total),
      free_vram_gb: validFree ? gib(free) : null,
      used_vram_gb: validFree ? gib(total - free) : null,
    });
  }
  // Shared memory can exceed the discrete card's capacity. Preserve runtime order within each class.
  const rank = { likely_dedicated: 0, unknown: 1, likely_shared: 2 };
  return devices.sort((a, b) => rank[a.memory_kind] - rank[b.memory_kind]);
}

function parseLlamaDeviceMemory(output) {
  const gpu = parseLlamaDeviceList(output)[0];
  if (!gpu) return null;
  return {
    sampled_at: new Date().toISOString(),
    gpu_name: gpu.name,
    vram_total_gb: gpu.vram_gb,
    vram_used_gb: gpu.used_vram_gb,
    vram_free_gb: gpu.free_vram_gb,
  };
}

module.exports = { isVirtualOrSoftwareGpu, memoryKind, parseLlamaDeviceList, parseLlamaDeviceMemory };
