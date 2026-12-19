const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { Readable } = require("node:stream");
const { createHash } = require("node:crypto");
const { createPersonal } = require("../search/personal.cjs");

test("an AI manual's matching instructions span chunks even if its vector snippet is an erase heading", t => {
  const { DatabaseSync } = require("node:sqlite");
  const { expandedPassage } = require("../search/personal-soma.cjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE documents(project_name,path,source_hash,content_hash);
    CREATE TABLE contents(content_hash,body);
    CREATE TABLE chunks(content_hash,char_start_offset,char_end_offset,body);
    INSERT INTO documents VALUES('ai','manual.pdf','verified','manual'),('search','other.pdf','verified','other');`);
  const sections = ["Check the transmitter first. ", "Programming the universal\nremote control for a sample television. ",
    "Select Add Remote. ", "Other controls. ".repeat(200), "Sample television. Erasing Universal Remotes."];
  db.prepare("INSERT INTO contents VALUES('manual',?)").run(sections.join(""));
  let start = 0;
  for (const section of sections) {
    db.prepare("INSERT INTO chunks VALUES('manual',?,?,?)").run(start, start + section.length, section);
    start += section.length;
  }
  const doc = {id:"manual",ext:"pdf",hash:"verified"};
  const question = "How do I program the universal remote control for a sample television?";
  const result = expandedPassage(db,doc,question);
  assert.match(result,/Check the transmitter/);
  assert.match(result,/Select Add Remote/);
  assert.doesNotMatch(result,/Erasing/);
  assert.equal(expandedPassage(db,{...doc,hash:"changed"},question), undefined);
  assert.equal(expandedPassage(db,doc,"How to repair faulty lights on a sample television"), undefined);
});

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "personal-test-"));
  const root = path.join(parent,"drive");
  await fs.mkdir(path.join(root,"Models"), {recursive:true});
  const calls = [];
  const rows = new Map();
  const adapter = {
    async scan(approved) {
      calls.push("scan");
      rows.clear();
      for (const policy of ["ai","search"]) {
        const dir = path.join(root,"Data","Personal",policy);
        for (const name of approved[policy]) {
          const body = await fs.readFile(path.join(dir,name));
          rows.set(policy+"/"+name, { source_hash:createHash("sha256").update(body).digest("hex"),
            extraction_status:"ready", chars:body.length, chunks:1, vectors:0, snippet:body.toString() });
        }
      }
    },
    states: () => rows,
    async extract() { calls.push("extract"); },
    async embed() {
      calls.push("embed");
      for (const [key,row] of rows) if (key.startsWith("ai/")) row.vectors = 1;
    },
    // Deliberately return out-of-scope candidates to exercise the final gate.
    async search() { return [...rows].map(([key,row]) => ({virtualPath:"soma://"+key,snippet:row.snippet})); },
    async clearCache() { calls.push("clear"); },
    async clean() { calls.push("clean"); },
  };
  const api = createPersonal(root,()=>adapter);
  const add = (data,policy="stored",groups=[],filename="manual.txt") =>
    api.upload(Readable.from([Buffer.from(data)]),{filename,groups,policy},Buffer.byteLength(data));
  const group = async title => (await api.change({op:"create",title})).id;
  t.after(async () => {
    await api.drain();
    await fs.rm(parent,{recursive:true,force:true});
  });
  return { root,api,adapter,add,group,calls,rows };
}

test("friendly names survive restart, preserve file identity and update search and citations", async t => {
  const { api, adapter, root, group, add, calls } = await fixture(t);
  const collection = await group("Cars");
  const filename = "27_CHEV_OM_en.txt";
  const { id } = await api.upload(Readable.from([Buffer.from("sample")]),
    { filename, displayName: "  Tahoe handbook  ", groups:[collection], policy:"ai" }, 6);
  await api.drain();
  const first = (await api.list()).libraries[0].files[0];
  assert.equal(first.title,"Tahoe handbook");
  const before = calls.length;
  await api.change({op:"rename",id,title:"2027 Tahoe — Owner’s Manual"});
  const next = (await api.list()).libraries[1].files[0];
  assert.equal(next.title,"2027 Tahoe — Owner’s Manual");
  assert.deepEqual({...next,title:first.title,displayName:first.displayName},{...first});
  assert.equal(calls.length,before);
  const {searchRows} = await import("../../app/frontend/src/services/library.js");
  const books = (await api.list()).libraries;
  for (const query of ["2027 Tahoe","27_CHEV"]) {
    const rows = searchRows(books,[],query,"name");
    assert.equal(rows.sources[0].title,next.title);
    assert.equal(rows.sources[0].url,first.url);
  }
  const hit = (await api.lookup("sample",[collection],true))[0];
  assert.equal(hit.source.title,next.title);
  assert.equal((await add("sample","stored",[],"copy.txt")).duplicate,next.title);
  await api.drain();
  const reopened = createPersonal(root,()=>adapter);
  assert.equal((await reopened.list()).libraries[0].files[0].title,next.title);
  await reopened.change({op:"rename",id,title:"  "});
  assert.equal((await reopened.list()).libraries[0].files[0].title,filename);
  await reopened.drain();
});

test("existing personal catalogs migrate safely and reject invalid names", async t => {
  const {api,root,adapter,add} = await fixture(t);
  const {id} = await add("sample");
  await api.drain();
  const {DatabaseSync} = require("node:sqlite");
  const db = new DatabaseSync(path.join(root,"Data","Personal","catalog.sqlite"));
  db.exec("ALTER TABLE files DROP COLUMN displayName");
  db.close();
  const migrated = createPersonal(root,()=>adapter);
  assert.equal((await migrated.list()).libraries[0].files[0].title,"manual.txt");
  for (const title of ["bad\nname", "x".repeat(181), null]) {
    await assert.rejects(migrated.change({op:"rename",id,title}),/display name/);
  }
  await migrated.change({op:"rename",id,title:"Reference"});
  const doc=(await migrated.list()).libraries[0].files[0];
  assert.equal(doc.title,"Reference");
  assert.equal(doc.policy,"stored");
  await migrated.drain();
});

test("Home counts stored files without initializing an empty workspace or indexing", async t => {
  const { api, root, add, calls } = await fixture(t);
  assert.equal(await api.documentCount(), 0);
  await assert.rejects(fs.access(path.join(root, "Data")), { code: "ENOENT" });
  await add("Stored only");
  await api.drain();
  assert.equal(await api.documentCount(), 1);
  assert.equal(api.busy(), false);
  assert.deepEqual(calls, []);
});

test("one copy across names and collections, no silent policy upgrade or overwrite", async t => {
  const {api,group,add,calls} = await fixture(t);
  const a = await group("Equipment"), b = await group("Cabin");
  const original = await add("one","stored",[a]);
  const duplicate = await add("one","ai",[b],"duplicate.txt");
  const other = await add("two");
  await api.drain();
  assert.equal(original.id,duplicate.id);
  assert.equal(duplicate.policy,"stored");
  assert.notEqual(other.id,original.id);
  const files = (await api.list()).libraries[0].files;
  assert.equal(files.length,2);
  assert.deepEqual(new Set(files.find(f => f.id===original.id).groups),new Set([a,b]));
  await api.change({op:"edit",id:a,title:"Renamed",docs:[other.id]});
  await api.change({op:"removeGroup",id:b});
  assert.equal((await api.list()).libraries[0].files.length,2);
  assert.equal((await api.list()).libraries[1].files[0].id,other.id);
  assert.deepEqual(calls,[]);
});

test("stored, lexical and AI access stay distinct across selections and deletion", async t => {
  const {api,group,add,rows,calls} = await fixture(t);
  const a = await group("A"), b = await group("B");
  await add("sensitive","stored",[a]);
  await add("keyword","search",[a]);
  const ai = await add("permitted","ai",[a,b]);
  await add("elsewhere","ai",[b]);
  await api.drain();
  assert.equal(rows.size,3);
  assert.deepEqual((await api.lookup("x",[a])).map(h=>h.excerpt).sort(),["keyword","permitted"]);
  assert.deepEqual((await api.lookup("x",[a],true)).map(h=>h.excerpt),["permitted"]);
  assert.equal((await api.lookup("x",[a,b],true)).length,2);
  await api.change({op:"assign",id:ai.id,groups:[b]});
  await assert.rejects(api.lookup("x",[a],true));
  assert.deepEqual(calls,["scan","embed"]);
  await api.change({op:"delete",id:ai.id});
  assert.equal((await api.lookup("x",[b],true)).length,1);
  await api.drain();
  assert.equal(rows.size,2);
  assert.ok(calls.includes("clear"));
  assert.equal((await api.list()).cleanup.length,0);
});

test("failed processing preserves the original and supports retry without chat", async t => {
  const {api,adapter,add,calls} = await fixture(t);
  const scan = adapter.scan;
  adapter.scan = async () => { throw Error("unavailable"); };
  const {id} = await add("test","search");
  await api.drain();
  assert.equal((await api.list()).libraries[0].files[0].status,"failed");
  adapter.scan = scan;
  await api.change({op:"retry",id});
  await api.drain();
  assert.equal((await api.list()).libraries[0].files[0].status,"ready");
  assert.deepEqual(calls,["scan"]);
});

test("unsafe or interrupted files never publish, opaque files remain stored only", async t => {
  const {api,add,calls} = await fixture(t);
  for (const name of ["../other.txt","run.exe","script.bat","payload.docm","CON.txt"])
    await assert.rejects(add("test","search",[],name));
  await assert.rejects(api.upload(Readable.from([Buffer.from("abc")]),{filename:"a.txt",policy:"stored"},10));
  await assert.rejects(add("invalid","stored",["soma:curated"]));
  assert.equal((await api.list()).libraries[0].files.length,0);
  for (const [data,name] of [["jpeg","photo.jpg"],["","empty.txt"],["bad","invalid.pdf"]])
    assert.equal((await add(data,"ai",[],name)).policy,"stored");
  await api.drain();
  assert.deepEqual(calls,[]);
});

test("portable catalog still resolves original bytes after restart and directory relocation", async t => {
  const {root,api,add} = await fixture(t);
  const {id} = await add("original");
  await api.drain();
  const moved = root+"-relocated";
  await fs.rename(root,moved);
  const reopened = createPersonal(moved);
  const doc = (await reopened.list()).libraries[0].files[0];
  assert.equal(doc.url,"/api/library/personal/file/"+id);
  assert.equal(await fs.readFile(path.join(moved,"Data/Personal/stored",id+".txt"),"utf8"),"original");
  await reopened.drain();
  await fs.rename(moved,root);
});

test("selected personal collections produce local chat citations and lexical excerpts only", async t => {
  const {api,group,add} = await fixture(t);
  const {personal} = require("../search/personal.cjs");
  const {searchLibrary,lookupSources} = require("../search/library");
  t.mock.method(personal,"lookup",api.lookup);
  t.mock.method(global,"fetch",async () => assert.fail("Unexpected HTTP request"));
  const id = await group("Manuals");
  await add("readable","search",[id]);
  const shared = await add("citation","ai",[id]);
  await add("private","stored",[id]);
  await api.drain();
  const result = await searchLibrary("term",[id,"personal:all"]);
  assert.equal(result.sources.length,1);
  assert.equal(result.sources[0].url,"/api/library/personal/file/"+shared.id);
  assert.match(result.context,/citation/);
  assert.doesNotMatch(result.context,/private|readable/);
  const lexical = await lookupSources("term",[id]);
  assert.deepEqual(lexical.sources.map(h=>h.excerpt).sort(),["citation","readable"]);
  await api.change({op:"removeGroup",id});
  await assert.rejects(searchLibrary("term",[id]));
});

test("partial deletion remains hidden, reports failure and can resume", async t => {
  const {api,adapter,add} = await fixture(t);
  const {id} = await add("test","search");
  await api.drain();
  adapter.clean = async () => {throw Error("interrupted");};
  await api.change({op:"delete",id});
  await api.drain();
  assert.equal((await api.list()).cleanup[0].id,id);
  assert.equal((await api.list()).libraries[0].files.length,0);
  adapter.clean = async () => {};
  await api.change({op:"delete",id});
  await api.drain();
  assert.equal((await api.list()).cleanup.length,0);
});

test("the scan excludes unregistered files and same-length replacements", async t => {
  const {root,api,add,rows} = await fixture(t);
  const doc = await add("public","ai");
  const folder = path.join(root,"Data","Personal","ai");
  await fs.writeFile(path.join(folder,doc.id+".txt"),"secret");
  await fs.writeFile(path.join(folder,"outside.txt"),"unapproved");
  const allowed = await add("approved","search");
  await api.drain();
  assert.deepEqual([...rows.keys()],["search/"+allowed.id+".txt"]);
  await assert.rejects(api.lookup("secret",["personal:all"],true),/No documents/);
});

test("revocation while a query runs excludes stale results from the final prompt", async t => {
  const {api,adapter,group,add} = await fixture(t);
  const collection = await group("Public");
  const change = await add("removed","ai",[collection]);
  const deleted = await add("deleted","ai",[collection]);
  await add("permitted","ai",[collection]);
  await api.drain();
  const search = adapter.search;
  adapter.search = async () => {
    const hits = await search();
    await api.change({op:"assign",id:change.id,groups:[]});
    await api.change({op:"delete",id:deleted.id});
    return hits;
  };
  const {personal} = require("../search/personal.cjs");
  t.mock.method(personal,"lookup",api.lookup);
  const {libraryChat} = require("../search/library");
  const result = await libraryChat([{role:"user",content:"question"}],[collection],x=>x);
  assert.equal(result.webSources.length,1);
  assert.match(result.messages.at(-1).content,/permitted/);
  assert.doesNotMatch(JSON.stringify(result),/removed|deleted/);
});
