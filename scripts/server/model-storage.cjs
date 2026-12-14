const fs = require("node:fs");
const path = require("node:path");

function modelStorage(studio, developmentRoot) {
  // A portable build always travels alongside Models. Only a separate checkout
  // needs the launcher override. Never create a replacement root on the host.
  if (developmentRoot && !path.isAbsolute(developmentRoot)) {
    throw new Error("PEPPER_ROOT must be an absolute path to the Pepper folder.");
  }
  const root = path.join(developmentRoot || path.dirname(studio), "Models");
  const directories = {
    MODELS: path.join(root, "Image"),
    LLM_MODELS: path.join(root, "Text"),
    SPEECH_MODELS: path.join(root, "Speech"),
    TTS_MODELS: path.join(root, "Voice"),
    TTS_CACHE: path.join(root, "Voice", "cache"),
    OPENVINO_MODELS: path.join(root, "Image", "OpenVINO"),
  };
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Pepper model storage unavailable. Connect the drive and check " + root);
  }
  for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
  return { ...directories, available: () => fs.existsSync(root) };
}

function textStorage(directory, models) {
  // Count each local GGUF once, including projectors, independent of the UI filter.
  const usedBytes = models.reduce((sum, model) =>
    sum + (model.linkedFrom || model.missing ? 0 : model.sizeBytes), 0);
  try {
    const { bavail, bsize } = fs.statfsSync(directory);
    return { usedBytes, freeBytes: bavail * bsize };
  } catch {
    return { usedBytes, freeBytes: null };
  }
}

module.exports = { modelStorage, textStorage };
