export const preferences = {
  fast: "Fast", balanced: "Balanced", maximum: "Maximum intelligence",
};

export const fitLabels = {
  recommended: "Recommended", fits: "Fits", tight: "Tight", unlikely: "Unlikely to fit", unknown: "Unknown",
};

const reasons = {
  "worker-active": "Unload to check available memory",
  "gpu-memory": "GPU memory reading unavailable",
  "gpu-identity": "GPU could not be matched",
  "multiple-gpus": "Memory is split across GPUs",
  "missing-projector": "Restore the paired projector",
  "tool-unavailable": "Estimator unavailable",
  "no-backend": "No inference backend detected",
  "unsupported-backend": "Backend has no estimator",
  "file-changed": "Refresh model files",
};

export const decisions = {
  onlyQualified: "Only verified option that meets the requirements",
  quality: "More checks passed in the local evaluation",
  qualityBand: "Stronger results in the local evaluation",
  fullOffload: "Fits with full GPU offload",
  lightHost: "Less work for the CPU",
  lighterWorkload: "Fewer model weights to process",
  smallerModel: "Smaller model",
  context: "More room for conversation",
  headroom: "More memory left after loading",
  stableOrder: "Equally rated options",
};

export function contextLabel(tokens) {
  if (!tokens) return "Auto context";
  return (tokens % 1024 ? tokens.toLocaleString() : tokens / 1024 + "K") + " context";
}

export function memoryLabel(mib) {
  if (!Number.isFinite(mib)) return "Unknown";
  return mib >= 1024 ? (mib / 1024).toFixed(1) + " GiB" : mib + " MiB";
}

export function configurationLabel(settings) {
  const backend = settings.preferredBackend?.toUpperCase();
  const layers = settings.gpuLayers;
  const offload = backend === "CPU" ? "" : layers === -1 ? "Full offload" : layers + " GPU layers";
  return [backend, contextLabel(settings.contextSize), offload].filter(Boolean).join(" · ");
}

export function previewModel(models, selected, running, previous) {
  for (const name of [selected, running, previous]) {
    const match = models.find(model => model.filename === name);
    if (match) return match;
  }
  return models.find(model => !model.eligibility?.warning) || models[0];
}

// Only offer the exact changes the estimator tried. Never merge arbitrary
// response fields into the user's settings.
export function draftAdjustment(row) {
  const change = row?.suggestion;
  if (!change || !["tight", "unlikely"].includes(row.fit)) return null;
  const { preferredBackend, contextSize, gpuLayers } = change;
  const labels = [];
  if (preferredBackend === "cpu") labels.push("CPU only");
  if (Number.isInteger(contextSize) && contextSize >= 512 && contextSize <= 32768 && contextSize % 512 === 0)
    labels.push(contextLabel(contextSize));
  if (Number.isInteger(gpuLayers) && gpuLayers >= 0 && gpuLayers < 50) labels.push(gpuLayers + " GPU layers");
  if (!labels.length || labels.length !== Object.keys(change).length) return null;
  return { label: labels.join(" · "), apply: draft => ({ ...draft, ...change, performanceProfile: "custom" }) };
}

export function recommendationFor(report, models) {
  const model = models.find(item => item.filename === report?.recommendation);
  if (!model?.eligibility?.recommend || model.eligibility.warning || model.missing || model.changed || model.linkedFrom ||
      !report.recommendedSettings || report.snapshot?.activeModel) return null;
  return model;
}

export function badgeFor(model, row, winner) {
  if (!row || model.missing || model.linkedFrom || model.changed || model.eligibility?.warning ||
      model.eligibility?.reason || row.reason === "review-required") return null;
  if (model.filename === winner?.filename) return { kind: "recommended", note: "With suggested settings" };
  const kind = row.fit !== "recommended" && Object.hasOwn(fitLabels, row.fit) ? row.fit : "unknown";
  if (kind === "unknown") return { kind, note: reasons[row.reason] || "Estimate unavailable" };
  const backend = row.backend?.toUpperCase();
  if (kind === "fits") return { kind, note: [backend, contextLabel(row.settings?.contextSize)].filter(Boolean).join(" · ") };
  const change = row.suggestion;
  const note = change?.preferredBackend === "cpu" ? "Try CPU" :
    change?.contextSize ? "Try " + contextLabel(change.contextSize) :
    change?.gpuLayers ? "Try " + change.gpuLayers + " GPU layers" :
    (row.reason === "vram" ? "GPU memory" : "System RAM") + " limited";
  return { kind, note };
}

// Recheck after the user confirms any thread warnings. Never silently substitute
// a different winner or profile for the one displayed.
export async function checkedOptions(advice, filename, fetchFit) {
  if (!advice) return {};
  const latest = await fetchFit(advice.request);
  const expected = advice.settings;
  const actual = latest.recommendedSettings;
  if (!actual || latest.snapshot?.activeModel || latest.recommendation !== filename ||
      Object.keys(actual).length !== Object.keys(expected).length ||
      Object.keys(expected).some(key => actual[key] !== expected[key])) {
    throw Error("The recommendation changed. Refresh the model list and review the new settings.");
  }
  return { ...expected, automatic: true };
}

// Use only the server's ranked, fitted profiles. Never promote a manual-only row.
export async function startPreferred({ report, models, preference, fallback, start, signal }) {
  if (report.snapshot?.activeModel) throw Error("Unload the active model and retry.");
  if (preference) {
    const model = models.find(item => item.filename === preference.filename);
    const row = report.models.find(item => item.filename === preference.filename);
    const compatible = row?.configuration?.settings || row?.startupSettings;
    if (!model || model.eligibility?.warning || !model.eligibility?.manual || (!compatible && row?.fit !== "fits")) {
      throw Error("Check this model's fit and load it manually in the model menu.");
    }
    return start(model.filename, { ...(row.fit === "fits" ? {} : compatible), rememberSelection: true },
      model.identity === "catalog");
  }
  const ranking = report.startupRanking ?? report.ranking;
  let failure;
  for (const filename of ranking || []) {
    const row = report.models.find(item => item.filename === filename);
    const settings = row?.configuration?.settings || row?.startupSettings;
    const model = models.find(item => item.filename === filename);
    if (!settings || !model || model.eligibility?.warning || model.changed || model.missing ||
        model.catalog?.status === "restricted" || (!model.eligibility?.recommend && !row.pendingVerification)) continue;
    signal.throwIfAborted();
    try {
      return await start(filename, { ...settings, automatic: true, modelFallback: !!failure }, row.pendingVerification);
    } catch (error) {
      if (failure || !fallback || signal.aborted || error.code === "MODEL_ALREADY_ACTIVE") throw error;
      failure = error;
    }
  }
  throw failure || Error("No reviewed model fits. Check available memory or verify a model in Models.");
}
