const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadCatalog } = require("./model-catalog.cjs");

const unavailable = "Model catalog unavailable or incomplete. Restore Models/models.json and refresh before deleting or moving models.";
const key = name => name.toUpperCase();

function protection(catalog) {
  const reserved = new Map();
  const companions = new Set();
  let complete = catalog.size > 0;
  for (const entry of catalog.values()) {
    if (typeof entry.included !== "boolean") complete = false;
    if (entry.included && entry.companions?.visionProjector) companions.add(entry.companions.visionProjector);
  }
  for (const entry of catalog.values()) {
    if (entry.included || companions.has(entry.sha256)) reserved.set(key(entry.file), entry);
    companions.delete(entry.sha256);
  }
  return { reserved, warning: complete && !companions.size ? "" : unavailable };
}

// Ownership follows the packaged filename, even when the GGUF header or timestamp changes.
function annotateInventory(models, policy) {
  const present = new Set();
  for (const model of models) {
    present.add(key(model.filename));
    const entry = policy.reserved.get(key(model.filename));
    if (entry) {
      model.packaged = true;
      if (!model.catalog) model.changed = true;
      if (entry.category === "projector") model.isProjector = true;
    }
  }
  for (const [name, entry] of policy.reserved) {
    if (present.has(name) || entry.category === "projector") continue;
    models.push({ filename: entry.file, missing: true, packaged: true, sizeBytes: 0, packageName: entry.name });
  }
}

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

function checkTextFile(dir, filename, removing = false) {
  if (!filename || /[\\/:*?"<>|\x00-\x1f]/.test(filename) || !/\.gguf$/i.test(filename)) {
    throw conflict("Choose a valid GGUF filename.");
  }
  const { reserved, warning } = protection(loadCatalog(dir));
  if (reserved.has(key(filename))) {
    throw conflict(filename + " is included with Pepper. Its filename is reserved.");
  }
  if (removing && warning) throw conflict(warning);
  // Require the long directory entry for removal, including on Windows with 8.3 aliases.
  const existing = fs.readdirSync(dir).find(name => key(name) === key(filename));
  if (removing && !existing) throw conflict("Model unavailable. Refresh My models.");
  if (!removing && (existing || fs.lstatSync(path.join(dir, filename), { throwIfNoEntry: false }))) {
    throw conflict(filename + " already exists. Choose another filename or remove the existing model first.");
  }
  return existing || filename;
}

// Both Studio instances can finish transfers at once. Publish the completed file
// exclusively, without a delete/rename window or a second copy of the weights.
function publishFile(source, destination) {
  try {
    fs.linkSync(source, destination);
  } catch (err) {
    if (err.code === "EEXIST") throw conflict(path.basename(destination) + " already exists.");
    if (process.platform !== "win32" || !["ENOTSUP", "ENOSYS", "EPERM", "EINVAL", "UNKNOWN", "EACCES"].includes(err.code)) throw err;
    // exFAT lacks hard links. The two-argument File.Move refuses existing destinations.
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "try { [System.IO.File]::Move($env:PEPPER_FROM, $env:PEPPER_TO) } catch { exit 1 }"],
      { windowsHide: true, env: { ...process.env, PEPPER_FROM: source, PEPPER_TO: destination } });
    if (result.status !== 0) throw conflict("Could not move the file. Check for an existing model and retry.");
    return;
  }
  fs.unlinkSync(source);
}

module.exports = { protection, annotateInventory, checkTextFile, publishFile };
