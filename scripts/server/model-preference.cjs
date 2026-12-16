const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Portable choices contain no absolute paths or backend settings. A reviewed
// model follows its digest across renames. Other GGUFs use their local basename.
function choiceFor(model) {
  return {
    version: 1,
    filename: model.filename,
    name: model.catalog?.name || model.metadata?.name || model.filename,
    sha256: model.catalog?.sha256 || null,
    unloaded: false,
  };
}

function readChoice(file) {
  try {
    if (fs.statSync(file).size > 16384) return null;
    const choice = JSON.parse(fs.readFileSync(file, "utf8"));
    if (choice?.version !== 1 || typeof choice.name !== "string" ||
        typeof choice.filename !== "string" || !/^[^\\/:]+\.gguf$/i.test(choice.filename) ||
        typeof choice.unloaded !== "boolean" ||
        (choice.sha256 !== null && !/^[a-f0-9]{64}$/.test(choice.sha256))) return null;
    return choice;
  } catch {
    return null;
  }
}

function resolveChoice(choice, models) {
  if (!choice) return null;
  const match = models.find(model => !model.missing && !model.linkedFrom && !model.isProjector &&
    model.eligibility?.manual !== false && !model.changed && (choice.sha256 ? model.catalog?.sha256 === choice.sha256
      : model.filename.toUpperCase() === choice.filename.toUpperCase()));
  return { filename: match?.filename || null, name: choice.name, unloaded: choice.unloaded };
}

function saveChoice(file, choice) {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(choice, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temporary, file);
    return "";
  } catch {
    try { fs.unlinkSync(temporary); } catch {}
    return "Pepper could not save your model preference. Check that the drive is writable.";
  }
}

function loadingOptions(input = {}) {
  return {
    mode: ["manual", "preload"].includes(input?.mode) ? input.mode : "needed",
    remember: input?.remember !== false,
    fallback: input?.fallback !== false,
    minutes: [5, 15, 30, 60].includes(input?.minutes) ? input.minutes : 0,
  };
}

function hostPreferences(directory, hostKey) {
  const file = path.join(directory, hostKey, "model-preference.json");
  const config = path.join(directory, hostKey, "loading.json");
  let options = loadingOptions();
  try { options = loadingOptions(JSON.parse(fs.readFileSync(config, "utf8"))); } catch {}
  let choice = options.remember ? readChoice(file) : null;
  return {
    get options() { return options; },
    get choice() { return choice; },
    select(value) {
      choice = value;
      return options.remember ? saveChoice(file, value) : "";
    },
    configure(input) {
      const next = loadingOptions(input);
      const warning = saveChoice(file, next.remember ? choice : null) || saveChoice(config, next);
      if (!warning) options = next;
      return warning;
    },
  };
}

module.exports = { choiceFor, readChoice, resolveChoice, saveChoice, hostPreferences };
