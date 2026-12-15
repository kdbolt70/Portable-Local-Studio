const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { fingerprint, rememberDigest, resolveFeatures } = require("./model-catalog.cjs");

// The verification reference survives a timestamp change. It must never be
// used to restore capabilities or silently substitute a different projector.
function modelFiles(model, models, catalog) {
  const reference = [...catalog.values()].find(item => item.file.toUpperCase() === model.filename.toUpperCase());
  function fileInfo(file, name, expected) {
    return {
      filename: name,
      expected: expected || null,
      sizeBytes: file?.sizeBytes || 0,
      missing: !file || !!file.missing,
      linked: !!file?.linkedFrom,
    };
  }
  const files = [fileInfo(model, model.filename, reference?.sha256)];
  const hash = reference?.companions?.visionProjector;
  if (hash) {
    const companion = [...catalog.values()].find(item => item.sha256 === hash);
    const installed = models.find(item => item.filename.toUpperCase() === companion?.file.toUpperCase());
    files.push(fileInfo(installed, installed?.filename || companion?.file || null, hash));
  } else {
    const { projector } = resolveFeatures(model, models);
    if (projector) files.push(fileInfo(projector, projector.filename, projector.catalog?.sha256));
  }
  return files;
}

function snapshot(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw Error("Only regular local files can be checked.");
  return fingerprint(stat);
}

async function verifyFiles(dir, files, signal, report) {
  const total = files.reduce((sum, file) => sum + (file.missing || file.linked ? 0 : file.sizeBytes), 0);
  let bytes = 0, lastUpdate = 0;
  const results = [], snapshots = new Map();
  for (const item of files) {
    signal.throwIfAborted();
    const { filename, expected, linked, missing } = item;
    if (missing || linked) {
      results.push({ filename, expected, status: missing ? "missing" : "linked" });
      continue;
    }
    if (!filename || /[\\/:]/.test(filename) || !/\.gguf$/i.test(filename)) throw Error("Invalid model file.");
    const file = path.join(dir, filename);
    snapshots.set(file, snapshot(file));
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { signal, highWaterMark: 1024 * 1024 })) {
      hash.update(chunk);
      bytes += chunk.length;
      if (Date.now() - lastUpdate >= 200) {
        lastUpdate = Date.now();
        report({ bytes, total, filename });
      }
    }
    const actual = hash.digest("hex");
    const status = !expected ? "untracked" : expected === actual ? "match" : "mismatch";
    results.push({ filename, expected, actual, status });
  }
  signal.throwIfAborted();
  // Recheck every file after the batch so a change to the model while its
  // projector is being read invalidates the result for the pair.
  for (const [file, before] of snapshots) {
    if (snapshot(file) !== before) throw Error("File changed during verification. Refresh and retry.");
  }
  for (const item of results) {
    if (!item.actual || !item.expected) continue;
    const file = path.join(dir, item.filename);
    rememberDigest(file, snapshots.get(file), item.actual);
  }
  return results;
}

module.exports = { modelFiles, verifyFiles };
