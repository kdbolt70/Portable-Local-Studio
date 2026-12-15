const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { libraryCatalog, searchLibrary } = require("../search/library");
const { openPdf } = require("../search/collections");

const hash = data => createHash("sha256").update(data).digest("hex");

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "library-")));
  const old = process.env.PEPPER_COLLECTION_HASHES;
  t.after(async () => {
    if (old === undefined) delete process.env.PEPPER_COLLECTION_HASHES;
    else process.env.PEPPER_COLLECTION_HASHES = old;
    await fs.rm(base, { recursive: true, force: true });
  });
  const folder = path.join(base, "guide");
  const root = path.join(folder, "documents");
  await fs.mkdir(root, { recursive: true });
  const pdf = path.join(root, "book.pdf");
  await fs.writeFile(pdf, "original");
  const manifest = JSON.stringify({
    schemaVersion: 1, id: "guide", name: "Guide", type: "curated", retrievalContext: "metadata only",
    documents: [{ path: "documents/book.pdf", title: "Book", publisher: "Press", sha256: hash("original") }],
    resources: [],
  });
  await fs.writeFile(path.join(folder, "collection.json"), manifest);
  process.env.PEPPER_COLLECTION_HASHES = path.join(base, "inventory.json");
  await fs.writeFile(process.env.PEPPER_COLLECTION_HASHES, JSON.stringify({ guide: hash(manifest) }));
  const mock = { pdf, calls: [], projects: [{ name: "guide", root }, { name: "test", root }],
    hit: { virtualPath: "soma://guide/book.pdf", body: "First\nEvidence", line: 2, context: "metadata only" } };
  t.mock.method(global, "fetch", async (url, options) => {
    if (new URL(url).port === "15421") {
      if (mock.noSites) throw new Error();
      if (url.pathname.startsWith("/catalog")) return new Response(
        '<entry><title>Site</title>_ftindex:yes<link href="/content/wiki"/></entry>');
      if (url.pathname === "/search") return new Response(
        "<item><title>Water</title><link>/content/wiki/Water</link></item>");
      return new Response("<p>Water is a subject mentioned here in a sufficiently long paragraph.</p>");
    }
    if (mock.noDocs) throw new Error();
    const body = JSON.parse(options.body);
    if (body.command === "project.list") return Response.json({ success: true, data: { projects: mock.projects } });
    mock.calls.push(body);
    return Response.json({ success: true, data: { results: [mock.hit] } });
  });
  return mock;
}

test("selected projects and websites share one citation sequence and only approved PDFs open", async t => {
  const m = await fixture(t);
  const result = await searchLibrary("Water [Attached File: private]", ["wiki", "soma:guide", "soma:guide"]);
  assert.deepEqual(m.calls.map(c => [c.options.project, c.args]), [[["guide"], ["Water"]]]);
  assert.deepEqual(result.sources.map(s => [s.index, s.provider]), [[1, "soma"], [2, "kiwix"]]);
  assert.match(result.context, /\[1\] Collection: Guide\nDocument: Book.*Evidence.*\[2\] Water/s);
  assert.doesNotMatch(result.context, /metadata only/);
  const url = result.sources[0].url;
  assert.equal(String(await openPdf(url)), "original");
  await assert.rejects(openPdf(url + "/../book.pdf"));
  await fs.writeFile(m.pdf, "modified");
  await assert.rejects(openPdf(url));
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /changed/);
});

test("unregistered, duplicate, stale and out-of-scope results fail closed", async t => {
  const m = await fixture(t);
  await assert.rejects(searchLibrary("Water", ["soma:test"]), /unavailable/);
  m.hit.virtualPath = "soma://test/book.pdf";
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /Unexpected/);
  m.projects.push(m.projects[0]);
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /unavailable/);
  m.projects.pop();
  await fs.appendFile(path.join(m.projects[0].root, "../collection.json"), " ");
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /unavailable/);
});

test("either provider remains discoverable and usable alone", async t => {
  const m = await fixture(t);
  m.noSites = true;
  assert.deepEqual((await libraryCatalog()).libraries.map(b => b.id), ["soma:guide"]);
  await searchLibrary("Water", ["soma:guide"]);
  const partial = await searchLibrary("Water", ["soma:guide", "wiki"]);
  assert.deepEqual(partial.sources.map(s => s.provider), ["soma"]);
  assert.match(partial.warnings[0], /Start Kiwix/);
  m.noSites = false;
  m.noDocs = true;
  assert.deepEqual((await libraryCatalog()).libraries.map(b => b.id), ["wiki"]);
  await searchLibrary("Water", ["wiki"]);
  await assert.rejects(searchLibrary("Water", ["wiki", "soma:guide"]), /SOMA/);
});
