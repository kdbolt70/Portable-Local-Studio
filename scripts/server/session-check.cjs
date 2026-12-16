const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

// Snapshot once at startup. Reading files in the status handler would compare
// the new files on disk with themselves, even when old code is still running.
function sessionKey(root, override) {
  const hash = createHash("sha256");
  const normalized = dir => process.platform === "win32" ? dir.toLowerCase() : dir;
  hash.update(JSON.stringify([normalized(path.resolve(root)), normalized(path.resolve(override || path.dirname(root))), process.version]));
  function add(relative) {
    const data = fs.readFileSync(path.join(root, relative));
    hash.update(JSON.stringify([relative, data.length])).update(data);
  }
  for (const dir of ["scripts/server", "scripts/search", "app/frontend/src"]) {
    const folder = path.join(root, dir);
    if (!fs.existsSync(folder)) continue;
    for (const file of fs.readdirSync(folder, { recursive: true }).sort()) {
      if (/\.(c?js|jsx|css|mjs|json)$/i.test(file)) add(path.join(dir, file));
    }
  }
  // Vite's entry point contains the content-hashed asset filenames.
  for (const file of ["app/dist/index.html", "app/frontend/index.html", "app/frontend/vite.config.js"]) {
    if (fs.existsSync(path.join(root, file))) add(file);
  }
  return hash.digest("hex");
}

async function checkSession(port, root, override) {
  let status;
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/api/backend-status", {
      headers: { Connection: "close" }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return "busy";
    status = await response.json();
  } catch (error) {
    return error.cause?.code === "ECONNREFUSED" ? "free" : "busy";
  }
  if (status?.build !== "text-image-v1") return "busy";
  if (!fs.existsSync(path.join(root, "app/dist/index.html"))) return "stale";
  return status.sessionKey === sessionKey(root, override) ? "ready" : "stale";
}

// The Library can be usable without AI and vice versa. Standby is healthy:
// this check never starts inference or promises that a particular model fits.
function readiness({ frontend, storage, backend, count, loaded, starting, failed }, library) {
  const studio = frontend ? { state: "ready", detail: "Local interface available" } :
    { state: "unavailable", detail: "Restore the Studio frontend build." };
  let ai;
  if (!storage) ai = { state: "unavailable", detail: "Reconnect the model drive." };
  else if (loaded) ai = { state: "ready", detail: loaded };
  else if (starting) ai = { state: "starting", detail: "Loading a local model" };
  else if (!backend) ai = { state: "unavailable", detail: "Check the llama.cpp installation." };
  else if (!count) ai = { state: "unavailable", detail: "Check installed files in Models." };
  else if (failed) ai = { state: "limited", detail: "Last load failed. Retry or choose another model." };
  else ai = { state: "standby", detail: count + " local chat model" + (count === 1 ? "" : "s") };
  const ready = studio.state === "ready" && ["standby", "ready"].includes(ai.state) &&
    library.sites.state === "ready" && library.collections.state === "ready" &&
    ["ready", "empty"].includes(library.documents.state);
  return { state: ready ? "ready" : "limited", studio, ai, library };
}

async function reportReadiness(port) {
  const response = await fetch("http://127.0.0.1:" + port + "/api/readiness", {
    redirect: "error", signal: AbortSignal.timeout(20000), headers: { Connection: "close" },
  });
  if (!response.ok) throw Error("Readiness check unavailable. Restart Studio and retry.");
  const { state, studio, ai, library } = await response.json();
  const { sites, collections, documents } = library;
  for (const [name, row] of Object.entries({ Studio: studio, AI: ai, Kiwix: sites, SOMA: collections, Personal: documents })) {
    console.log(name + " - " + row.state + (row.detail ? " - " + row.detail : ""));
  }
  if (state !== "ready") console.warn("Check service details in Pepper or retry after startup.");
  return state === "ready" ? 0 : 3;
}

if (require.main === module) {
  const port = Number(process.env.PORT);
  checkSession(port, path.resolve(__dirname, "../.."), process.env.PEPPER_ROOT).then(async state => {
    if (process.argv.includes("--check")) {
      if (state === "ready") {
        process.exitCode = await reportReadiness(port);
        return;
      }
      if (state === "busy") {
        console.error("Cannot verify Studio on port " + port + ". Check the original window.");
        process.exitCode = 2;
        return;
      }
      if (state === "free") {
        console.log("Studio is stopped. Launch Pepper to check AI and Library services.");
        process.exitCode = 1;
        return;
      }
    }
    if (state === "stale") console.error("A different or outdated Pepper session is running. Save your work, use the matching Restart command, or press Ctrl+C in the original window for older versions.");
    if (state === "busy") console.error("Cannot verify Pepper on port " + port + ". Check the original window before retrying.");
    process.exitCode = { ready: 0, free: 10, stale: 2, busy: 3 }[state];
  }).catch(error => {
    console.error("Cannot check Pepper files:", error.message);
    process.exitCode = 3;
  });
}

module.exports = { sessionKey, checkSession, readiness };
