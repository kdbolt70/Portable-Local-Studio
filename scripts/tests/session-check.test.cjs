const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sessionKey, checkSession } = require("../server/session-check.cjs");

test("only reuse a matching session, even when the API build label stays the same", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Pepper session "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = ["scripts/server/serve.cjs", "scripts/search/library.js",
    "app/frontend/src/App.jsx", "app/dist/index.html"];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "original");
  }
  let body = { build: "text-image-v1", sessionKey: sessionKey(root) };
  const server = http.createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/api/backend-status");
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  assert.equal(await checkSession(port, root), "ready");
  assert.equal(await checkSession(port, root, path.join(root, "other drive")), "stale");
  for (const file of files) {
    fs.writeFileSync(path.join(root, file), "modified");
    assert.equal(await checkSession(port, root), "stale");
    fs.writeFileSync(path.join(root, file), "original");
  }
  body = { build: "text-image-v1" };
  assert.equal(await checkSession(port, root), "stale");
  body = { build: "other" };
  assert.equal(await checkSession(port, root), "busy");
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(await checkSession(port, root), "free");
});

test("missing API routes give Pepper restart instructions", async t => {
  const { loadingPreferences } = await import("../../app/frontend/src/services/api.js");
  t.mock.method(global, "fetch", async () => Response.json({ error: "Unknown API endpoint" }, { status: 404 }));
  await assert.rejects(loadingPreferences(), /stop Pepper.*refresh/i);
});

test("readiness distinguishes an idle AI from failures without masking Library state", () => {
  const { readiness } = require("../server/session-check.cjs");
  const studio = { frontend: true, storage: true, count: 2, backend: true };
  const library = { sites: { state: "ready" }, collections: { state: "ready" }, documents: { state: "empty" } };
  const idle = readiness(studio, library);
  assert.equal(idle.state, "ready");
  assert.equal(idle.ai.state, "standby");
  for (const change of [{ storage: false }, { count: 0 }, { backend: false }, { failed: true }]) {
    const limited = readiness({ ...studio, ...change }, library);
    assert.equal(limited.state, "limited");
    assert.equal(limited.library.sites.state, "ready");
  }
  assert.equal(readiness({ ...studio, frontend: false }, library).studio.state, "unavailable");
  for (const name of ["sites", "collections", "documents"]) {
    const limited = readiness({ ...studio, loaded: "Example" }, { ...library, [name]: { state: "limited" } });
    assert.equal(limited.ai.detail, "Example");
    assert.equal(limited.state, "limited");
  }
});
