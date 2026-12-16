const fs = require("node:fs");
const path = require("node:path");
const { readGguf } = require("./gguf.cjs");

const states = new Set(["detected", "verified", "unsupported", "unknown"]);
const digest = /^[a-f0-9]{64}$/;
// Two reviewed prompts per dimension. Null means untested, 0 means both failed.
function publicQuality(review) {
  if (review?.suite !== "smoke-v1") return undefined;
  const result = { suite: review.suite };
  for (const key of ["chat", "reasoning", "retrieval", "coding", "vision"]) {
    if (![null, 0, 1, 2].includes(review[key])) return undefined;
    result[key] = review[key];
  }
  return result;
}
// Only public repository coordinates and a license label travel with the disk.
// Never forward credentials, query strings or private review notes.
function publicSource(source) {
  const match = /^https:\/\/huggingface\.co\/([\w.-]+)\/([\w.-]+)\/?$/.exec(source?.url || "");
  if (!match || match.slice(1).some(part => part === "." || part === "..")) return undefined;
  return { url: match[0], provider: match[1], license: typeof source.license === "string" ? source.license : "" };
}

function loadCatalog(dir) {
  // Deployment hashes the files. This inexpensive change check is a cache
  // invalidator, not cryptographic verification of an untrusted drive.
  try {
    const file = path.join(dir, "..", "models.json");
    if (fs.statSync(file).size > 4 * 1024 * 1024) return new Map();
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    const entries = new Map(), hashes = new Set(), names = new Set();
    if (catalog.version !== 1 || !Array.isArray(catalog.models)) return entries;
    for (const m of catalog.models) {
      if (!m || typeof m.file !== "string" || typeof m.sha256 !== "string" || !digest.test(m.sha256) ||
          typeof m.id !== "string" || typeof m.name !== "string" ||
          !/^([^\\/:*?"<>|\x00-\x1f]+)\.gguf$/i.test(m.file) ||
          names.has(m.file.toUpperCase()) || hashes.has(m.sha256) ||
          !["candidate", "testing", "approved", "restricted"].includes(m.status)) return new Map();
      names.add(m.file.toUpperCase());
      entries.set(m.file, m);
      hashes.add(m.sha256);
    }
    return entries;
  } catch {
    return new Map();
  }
}

// A completed check overrides deployment attributes only for this exact snapshot.
const checks = new Map();
const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
function rememberDigest(file, snapshot, actual) {
  checks.set(file, { snapshot, actual });
}

function describeModel(file, stat, catalog) {
  const m = [...catalog.values()].find(item => item.file.toUpperCase() === path.basename(file).toUpperCase());
  const reviewNote = m?.status === "restricted" ? m.description || "Stability under review." : undefined;
  let metadata;
  try { metadata = readGguf(file); } catch (error) {
    // Bounded inspection can fail on real models with unusually large metadata.
    const metadataLimited = /^(Excessive|Unsupported GGUF (array|type))/.test(error.message) ||
      (error.message === "Invalid or oversized GGUF metadata" && stat.size >= 128 * 1024 * 1024);
    return { isProjector: false, invalid: !metadataLimited, metadataLimited, changed: !!m, reviewNote };
  }
  const check = checks.get(file);
  const actual = check?.snapshot === fingerprint(stat) ? check.actual : null;
  if (check && !actual) checks.delete(file);
  const identity = !m ? "untracked" : actual ? (actual === m.sha256 ? "verified" : "mismatch")
    : stat.size === m.sizeBytes && stat.mtimeMs === m.mtimeMs ? "catalog" : "changed";
  const entry = identity === "catalog" || identity === "verified" ? m : null;
  const capabilities = { ...metadata.capabilities };
  for (const key of Object.keys(capabilities)) {
    const rating = entry?.capabilities?.[key];
    if (states.has(rating)) capabilities[key] = rating;
  }
  return {
    metadata, capabilities, isProjector: metadata.isProjector, identity,
    changed: !!m && !entry,
    reviewNote: entry ? undefined : reviewNote,
    catalog: entry && {
      source: publicSource(entry.source),
      quality: publicQuality(entry.quality),
      included: entry.included === true,
      id: entry.id, name: entry.name, publisher: entry.publisher, description: entry.description,
      category: entry.category, status: entry.status, sha256: entry.sha256,
      visionProjector: entry.companions?.visionProjector,
    },
  };
}

function matchingProjectors(metadata, projectors) {
  if (!metadata?.name || !metadata.family) return [];
  return projectors.filter(p => p.metadata?.isProjector && p.metadata.visionEncoder &&
    p.metadata.name === metadata.name && p.metadata.family === metadata.family);
}

function resolveFeatures(model, models, requested) {
  const { capabilities, metadata, catalog } = model || {};
  const supportsThinking = ["detected", "verified"].includes(capabilities?.thinking);
  const projectors = models.filter(p => p.isProjector && !p.missing);
  const expected = catalog?.visionProjector;
  let projector;
  if (capabilities?.vision !== "unsupported") {
    if (expected) {
      // Never substitute a different artifact for a reviewed companion.
      projector = projectors.find(p => p.catalog?.sha256 === expected);
    } else if (requested) {
      projector = projectors.find(p => p.filename === requested);
    } else if (capabilities?.vision === "detected") {
      const matching = matchingProjectors(metadata, projectors);
      if (matching.length === 1) projector = matching[0];
    }
  }
  const isMultimodal = !!projector || !!expected || ["detected", "verified"].includes(capabilities?.vision);
  return { supportsThinking, isMultimodal, projector };
}
module.exports = { fingerprint, rememberDigest, publicSource, publicQuality, loadCatalog, describeModel, resolveFeatures, matchingProjectors };
