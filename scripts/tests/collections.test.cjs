const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { libraryCatalog, searchLibrary, lookupSources, libraryChat } = require("../search/library");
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
    hit: { virtualPath: "soma://guide/book.pdf", body: "First\nEvidence", snippet: "Evidence", line: 2, context: "metadata only" } };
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
    if (["project.list", "status"].includes(body.command)) return Response.json({ success: true, data: { projects: mock.projects } });
    mock.calls.push(body);
    if (mock.noHybrid && body.command === "search.hybrid") return Response.json({ success: false });
    if (mock.malformedHybrid && body.command === "search.hybrid") return Response.json({ success: true, data: {} });
    return Response.json({ success: true, data: { results: mock.hits || [mock.hit] } });
  });
  return mock;
}

test("approved resource-only PDFs open offline and never enter retrieval", async t => {
  const mock = await fixture(t);
  const {listCollections,collectionSummary,readerSource} = require("../search/collections");
  const base = path.dirname(process.env.PEPPER_COLLECTION_HASHES);
  const data = path.join(base,"Data");
  await fs.mkdir(data);
  const config = path.join(data,"collection-hashes.json");
  await fs.copyFile(process.env.PEPPER_COLLECTION_HASHES,config);
  process.env.PEPPER_COLLECTION_HASHES = config;
  const folder = path.join(base,"Knowledge/Documents/prints");
  await fs.mkdir(path.join(folder,"resources"),{recursive:true});
  const pdf = path.join(folder,"resources/card.pdf");
  await fs.writeFile(pdf,"print");
  const manifest = JSON.stringify({id:"prints",name:"Prints",schemaVersion:1,type:"curated",
    documents:[],resources:[{path:"resources/card.pdf",sha256:hash("print"),title:"Card"}]});
  await fs.writeFile(path.join(folder,"collection.json"),manifest);
  await fs.writeFile(path.join(data,"collection-views.json"),JSON.stringify({prints:hash(manifest)}));
  assert.deepEqual((await collectionSummary(true)).libraries.map(l=>l.id),["soma:guide"]);
  const both = await listCollections();
  assert.equal(both.libraries.length,2);
  assert.equal(both.libraries[1].searchable,false);
  await assert.rejects(searchLibrary("water",["soma:prints"]),/unavailable/);
  assert.equal(mock.calls.length,0);
  mock.noDocs = true;
  const offline = await listCollections();
  assert.equal(offline.libraries.length,1);
  assert.match(offline.warnings[0],/SOMA/);
  const url = offline.libraries[0].files[0].url;
  assert.equal((await openPdf(url)).toString(),"print");
  await assert.rejects(readerSource(url),/View-only/);
  await fs.writeFile(pdf,"other");
  await assert.rejects(openPdf(url),/changed/);
  await fs.appendFile(path.join(folder,"collection.json")," ");
  await assert.rejects(openPdf(url),/unavailable/);
});


test("Home checks manifests without reading PDFs or searching and tolerates individual failures", async t => {
  const m = await fixture(t);
  const { homeLibrary } = require("../search/library");
  t.mock.method(require("../search/personal.cjs").personal, "documentCount", async () => 2);
  const read = fs.readFile;
  const reads = [];
  t.mock.method(fs, "readFile", (file, ...args) => { reads.push(file); return read(file, ...args); });
  const result = await homeLibrary();
  assert.equal(result.partial, false);
  assert.deepEqual(result.libraries.map(b => b.id), ["soma:guide", "wiki", "personal:all"]);
  assert.equal(result.libraries[0].count, 1);
  assert.equal(result.libraries[0].files, undefined);
  assert.ok(!reads.includes(m.pdf));
  await fs.unlink(m.pdf);
  m.noSites = true;
  const partial = await homeLibrary();
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.libraries.map(b => b.id), ["personal:all"]);
  assert.deepEqual(m.calls, []);
});

test("health checks approved collections with a scoped lexical query only", async t => {
  const m = await fixture(t);
  m.projects[0].stats = { lexical:1, pending:0, failed:0 };
  const { collectionHealth } = require("../search/collections.js");
  assert.deepEqual(await collectionHealth(), {state:"ready",count:1,indexed:1,warnings:[]});
  assert.deepEqual(m.calls.map(c => [c.command,c.options.project]), [["search.lexical",["guide"]]]);
  m.projects[0].stats.pending = 1;
  assert.equal((await collectionHealth()).state, "limited");
});

test("selected projects and websites share one citation sequence and only approved PDFs open", async t => {
  const m = await fixture(t);
  const result = await searchLibrary("Water [Attached File: private]", ["wiki", "soma:guide", "soma:guide"]);
  assert.deepEqual(m.calls.map(c => c.command), ["search.vector"]);
  assert.deepEqual(m.calls.map(c => [c.options.project, c.args]), [[["guide"], ["Water"]]]);
  assert.deepEqual(result.sources.map(s => [s.index, s.provider]), [[1, "soma"], [2, "kiwix"]]);
  assert.match(result.context, /\[1\] Document: Book\nPublisher: Press\nCollection: Guide.*Evidence.*\[2\] Water/s);
  assert.doesNotMatch(result.context, /metadata only/);
  const url = result.sources[0].url;
  assert.equal(String(await openPdf(url)), "original");
  await assert.rejects(openPdf(url + "/../book.pdf"));
  await fs.writeFile(m.pdf, "modified");
  await assert.rejects(openPdf(url));
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /changed/);
});

test("reader chat verifies the open PDF on every question and never queries other files",async t=>{
  const m=await fixture(t);
  const url="/api/library/pdf/guide/"+hash("original")+".pdf";
  const reader={url,passages:[{page:8,text:"Open PDF text"}]};
  const messages=[{role:"user",content:"Where is the water?"}];
  const ask=()=>libraryChat(messages,[],String,false,{reader});
  const response=await ask();
  assert.equal(response.webSources[0].url,url+"#page=8");
  assert.match(response.messages.at(-1).content,/Open PDF text/);
  assert.equal(messages[0].content,"Where is the water?");
  assert.deepEqual(m.calls,[]);
  await fs.writeFile(m.pdf,"modified");
  await assert.rejects(ask(),/changed/);
});

test("manual chat uses vector search unless hybrid is explicitly enabled for this request", async t => {
  const m = await fixture(t);
  const ask = options => libraryChat([{role:"user",content:"Water"}],["soma:guide"],v=>v,false,options);
  await ask();
  await ask({ hybrid:true });
  await ask();
  await ask({ hybrid:"false" });
  assert.deepEqual(m.calls.map(c=>c.command),["search.vector","search.hybrid","search.vector","search.vector"]);
  assert.ok(m.calls.every(c=>c.options.project.join() === "guide"));
});

test("failed vector search never starts additional hybrid models", async t => {
  const m = await fixture(t);
  m.hits = {};
  await assert.rejects(searchLibrary("Water", ["soma:guide"]),/Invalid vector/);
  assert.deepEqual(m.calls.map(c=>c.command),["search.vector"]);
});

test("hybrid search falls back to vector search within the same selected project", async t => {
  const m = await fixture(t);
  m.noHybrid = true;
  const result = await searchLibrary("Water", ["soma:guide"], { hybrid:true });
  assert.deepEqual(m.calls.map(c => c.command), ["search.hybrid", "search.vector"]);
  assert.deepEqual(m.calls[0].options, m.calls[1].options);
  assert.deepEqual(m.calls[1].options.project, ["guide"]);
  assert.equal(result.sources.length, 1);
  assert.match(result.warnings[0], /Used semantic search/);
});

test("an invalid hybrid response triggers fallback while an empty result does not", async t => {
  const m = await fixture(t);
  m.malformedHybrid = true;
  const recovered = await searchLibrary("Water", ["soma:guide"], { hybrid:true });
  assert.equal(recovered.sources.length, 1);
  assert.deepEqual(m.calls.map(c => c.command), ["search.hybrid", "search.vector"]);

  m.calls.length = 0;
  m.malformedHybrid = false;
  m.hits = [];
  await assert.rejects(searchLibrary("Water", ["soma:guide"], { hybrid:true }), /No usable passages/);
  assert.deepEqual(m.calls.map(c => c.command), ["search.hybrid"]);
});

test("unregistered, duplicate, stale and out-of-scope results fail closed", async t => {
  const m = await fixture(t);
  await assert.rejects(searchLibrary("Water", ["soma:test"]), /unavailable/);
  m.hit.virtualPath = "soma://test/book.pdf";
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /Unexpected/);
  assert.deepEqual(m.calls.map(c => c.command), ["search.vector"]);
  m.projects.push(m.projects[0]);
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /unavailable/);
  m.projects.pop();
  await fs.appendFile(path.join(m.projects[0].root, "../collection.json"), " ");
  await assert.rejects(searchLibrary("Water", ["soma:guide"]), /unavailable/);
});

test("pending or failed indexes still allow verified originals to open", async t => {
  const m = await fixture(t);
  m.projects[0].stats = { lexical: 0, pending: 1, failed: 0 };
  const catalog = await libraryCatalog();
  assert.equal(catalog.libraries[0].searchable, false);
  assert.match(catalog.warnings[0], /0 of 1 PDFs indexed, 1 pending/);
  assert.equal((await openPdf(catalog.libraries[0].files[0].url)).toString(), "original");
  m.projects[0].stats = { lexical: 0, pending: 0, failed: 1 };
  assert.match((await libraryCatalog()).warnings[0], /1 failed/);
});

test("standalone Library returns approved filenames and lexical matches without inference", async t => {
  const m = await fixture(t);
  const { libraries } = await libraryCatalog();
  assert.equal(libraries[0].files[0].filename, "book.pdf");
  const result = await lookupSources("Water", ["soma:guide", "wiki"]);
  assert.deepEqual(m.calls.map(call => call.command), ["search.lexical"]);
  assert.deepEqual(m.calls[0].options.project, ["guide"]);
  assert.deepEqual(result.sources.map(item => item.provider), ["soma", "kiwix"]);
  assert.match(result.sources[0].excerpt, /Evidence/);
  assert.deepEqual(result.warnings, []);
  assert.equal((await openPdf(result.sources[0].url)).toString(), "original");
  m.noDocs = true;
  const partial = await lookupSources("Water", ["soma:guide", "wiki"]);
  assert.deepEqual(partial.sources.map(item => item.provider), ["kiwix"]);
  assert.match(partial.warnings[0], /SOMA/);
});

test("standalone Library excludes unreviewed documents and changed bytes", async t => {
  const m = await fixture(t);
  const unreviewed = await lookupSources("water", ["soma:test"]);
  assert.deepEqual(unreviewed.sources, []);
  assert.equal(m.calls.length, 0);
  await fs.appendFile(m.pdf, "changed");
  const changed = await lookupSources("water", ["soma:guide"]);
  assert.deepEqual(changed.sources, []);
  assert.match(changed.warnings[0], /changed/);
});

test("quoted lexical lookup groups distinct passages without requesting the whole document", async t => {
  const m = await fixture(t);
  m.hits = [m.hit, m.hit, { ...m.hit, snippet: "Later evidence", line: 19 }];
  const { sources } = await lookupSources('"later evidence"', ["soma:guide"]);
  assert.deepEqual(m.calls[0].args, ['"later evidence"']);
  assert.equal(m.calls[0].options.full, undefined);
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].passages.map(p => p.line), [2, 19]);
  assert.equal(sources[0].excerpt, "Evidence");
  assert.equal(sources[0].page, undefined);
});

test("a same-length replacement invalidates the preview and opening still checks the original", async t => {
  const m = await fixture(t);
  const { libraries } = await libraryCatalog("soma");
  const file = libraries[0].files[0];
  const original = await fs.stat(m.pdf);
  await fs.writeFile(m.pdf, "replaced");
  await fs.utimes(m.pdf, original.atime, original.mtime);
  assert.deepEqual((await lookupSources("water", ["soma:guide"])).sources, []);
  await assert.rejects(openPdf(file.url), /changed/);
});

test("unreviewed project snippets never enter the discovery response", async t => {
  const m = await fixture(t);
  m.hit.virtualPath = "soma://test/book.pdf";
  m.hit.snippet = "Unreviewed source text";
  const result = await lookupSources("water", ["soma:guide", "wiki"]);
  assert.deepEqual(result.sources.map(source => source.provider), ["kiwix"]);
  assert.doesNotMatch(JSON.stringify(result), /Unreviewed source text/);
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

test("a relevant passage can be far from the SOMA hit, with semantic fallback on ties", async t => {
  const m = await fixture(t);
  m.hit.body = "Heading\nOriginal semantic result\n" + "filler\n".repeat(50) + "Spare phone chargers and flashlight batteries";
  const ask = async q => (await searchLibrary(q, ["soma:guide"])).context;
  assert.match(await ask("Which flashlight battery and phone charger?"), /Spare phone/);
  assert.match(await ask("unrelated"), /Original semantic/);
  assert.doesNotMatch(await ask("unrelated [Attached File: secret] flashlight"), /Spare phone/);
});

test("a PDF condition just past the excerpt limit survives without copying the rest of the document", async t => {
  const m = await fixture(t);
  m.hit.body = "Heading\n" + "x".repeat(1090) + " Open only\non Mondays. " + "later content ".repeat(500);
  const {context} = await searchLibrary("Hours",["soma:guide"]);
  assert.match(context,/Open only\non Mondays\./);
  assert.doesNotMatch(context,/later content/);
});

test("a named document suppresses unrelated suggestions but a comparison keeps both citations", async t => {
  const m = await fixture(t);
  const manifestFile = path.join(m.projects[0].root, "../collection.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile,"utf8"));
  const data = "rail schedule";
  await fs.writeFile(path.join(m.projects[0].root,"rail.pdf"),data);
  manifest.documents.push({path:"documents/rail.pdf",title:"Rail timetable",publisher:"Sample",sha256:hash(data)});
  const raw = JSON.stringify(manifest);
  await fs.writeFile(manifestFile,raw);
  await fs.writeFile(process.env.PEPPER_COLLECTION_HASHES,JSON.stringify({guide:hash(raw)}));
  m.hits = [m.hit,{...m.hit,body:"Intro\nTrain times",virtualPath:"soma://guide/rail.pdf"}];
  const ask = question => libraryChat([{role:"user",content:question}],["soma:guide"],x=>x);
  const single = await ask("What does the rail timetable say?");
  assert.equal(single.webSources.length,1);
  assert.equal(single.webSources[0].index,1);
  assert.match(single.libraryContext,/Train times/);
  assert.doesNotMatch(single.libraryContext,/Evidence/);
  const both = await ask("Compare the rail timetable and book.");
  assert.deepEqual(both.webSources.map(s=>s.index),[1,2]);
  assert.match(both.libraryContext,/Evidence.*Train times/s);
  assert.equal((await ask("Timetable?")).webSources.length,2);
});

test("approved PDF status and edition reach browse, lookup and chat without interpreting creation dates", async t => {
  const m = await fixture(t);
  const {referenceLabel, librarySource} = await import("../../app/frontend/src/services/library.js");
  const pathName = path.join(m.projects[0].root, "../collection.json");
  const data = JSON.parse(await fs.readFile(pathName,"utf8"));
  const file = data.documents[0];
  file.editionOrMetadata = "PDF created 1998-01-01";
  async function approve() {
    const raw = JSON.stringify(data);
    await fs.writeFile(pathName,raw);
    await fs.writeFile(process.env.PEPPER_COLLECTION_HASHES, JSON.stringify({guide:hash(raw)}));
  }
  await approve();
  assert.equal(referenceLabel((await searchLibrary("Water",["soma:guide"])).sources[0]), "");
  file.referenceStatus = "superseded";
  await approve();
  const [book] = (await libraryCatalog("soma")).libraries;
  const row = librarySource(book,book.files[0]);
  assert.equal(referenceLabel(row), "Superseded");
  assert.match(row.detail, /PDF created 1998-01-01/);
  assert.equal(referenceLabel((await lookupSources("Water",["soma:guide"])).sources[0]), "Superseded");
  const reply = await libraryChat([{role:"user",content:"Water"}],["soma:guide"],x=>x);
  assert.match(reply.libraryContext, /Reference status: superseded/);
  assert.equal(referenceLabel(reply.webSources[0]), "Superseded");
});
