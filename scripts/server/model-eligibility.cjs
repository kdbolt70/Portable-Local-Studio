// Ownership protects filenames. Only the current file's identity can confer
// capabilities or qualify it for unattended use. Hardware fit is a separate question.
function reviewedFile(model) {
  return model.identity === "verified" && model.catalog?.included === true &&
    ["testing", "approved"].includes(model.catalog.status);
}

function eligibility(model, catalogReady = true, projector) {
  const { catalog, identity } = model;
  let reason = "";
  if (model.missing) reason = "File unavailable. Restore the file and refresh My models.";
  else if (model.linkedFrom) reason = "Import the original GGUF onto the Pepper drive before loading it.";
  else if (model.isProjector) reason = "A vision projector needs its text model.";
  else if (model.invalid || ["speech", "image"].includes(model.detectedKind))
    reason = "This file has no readable text model header. Check the GGUF and try again.";
  else if (model.metadata?.architecture?.toLowerCase() === "mllama")
    reason = "This llama.cpp build does not support the mllama architecture.";

  let label = "", warning = "";
  if (!reason) {
    if (model.changed) {
      label = identity === "mismatch" ? "Checksum mismatch" : "File changed";
      warning = identity === "mismatch"
        ? "This file differs from the packaged copy. Check its source before loading it."
        : "This file may differ from the packaged copy. You can verify it in Models > Details.";
      if (model.reviewNote) warning += " Original model: " + model.reviewNote;
    } else if (catalog?.status === "restricted") {
      label = "Experimental";
      warning = catalog.description || "A stability concern is under review. You can still load this model manually.";
    } else if (!catalogReady) {
      label = "Catalog unavailable";
      warning = "Pepper cannot check the catalog for stability warnings. Only load files you trust.";
    } else if (model.metadataLimited) {
      label = "Limited metadata";
      warning = "Pepper could not inspect all the metadata. You can try loading this file manually.";
    }
  }
  // A projector may be loaded alongside the text model, never on its own.
  const benchmark = !reason && !warning && catalogReady && reviewedFile(model) &&
    (!projector || reviewedFile(projector));
  return { manual: !reason, reason, label, warning, benchmark,
    recommend: benchmark && model.capabilities?.chat === "verified" };
}

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });

function checkSelection(model, settings, benchmark = false) {
  const policy = model?.eligibility;
  if (!policy?.manual) throw conflict(policy?.reason || "Select an available text model.");
  if (benchmark && (settings.manualBenchmark !== true || settings.automatic === true)) {
    if (!policy.benchmark) throw conflict("This file is ineligible for unattended benchmarking.");
  } else if (settings.automatic === true) {
    if (!policy.recommend) throw conflict("This file is ineligible for automatic selection.");
  } else if (policy.warning && (benchmark || settings.rememberSelection === true) &&
      settings.reviewedWarning !== policy.warning) {
    throw conflict("Model information changed. Refresh and review the warning before continuing.");
  }
}
module.exports = { eligibility, checkSelection };
