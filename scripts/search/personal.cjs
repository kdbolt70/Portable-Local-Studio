const fs = require("node:fs/promises");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { personalSoma } = require("./personal-soma.cjs");

const prefix = "/api/library/personal";
const all = "personal:all";
const text = ["txt", "md", "markdown", "csv", "html", "htm", "json", "xml"];
const rich = ["pdf", "docx", "xlsx", "pptx", "epub"];
const opaque = ["doc", "xls", "ppt", "rtf", "odt", "ods", "odp", "png", "jpg", "jpeg", "webp", "tif", "tiff"];
const fileUrl = id => prefix + "/file/" + id;
function relative(doc) {
  check(["stored","search","ai"].includes(doc.policy) && /^[a-f0-9-]{36}$/.test(doc.id) &&
    [...text, ...rich, ...opaque].includes(doc.ext));
  return doc.policy + "/" + doc.id + "." + doc.ext;
}

class UserError extends Error {}
function check(condition, message = "Invalid document or collection.") {
  if (!condition) throw new UserError(message);
}
function displayName(value) {
  check(typeof value === "string" && value.length <= 180 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(value),
    "Use a single line of up to 180 characters for the display name.");
  return value.trim() || null;
}
function formatError(error) {
  return error instanceof UserError ? error.message : error.code === "ENOSPC" ?
    "Not enough space on the drive." : "Personal library unavailable. Check the drive and try again.";
}
function formatAllowed(ext, size, head) {
  if (!size) return false;
  if (text.includes(ext)) {
    if (size > 8 * 1024 * 1024 || head.includes(0) ||
        /^(%PDF|GIF8|BM|RIFF|ID3|OggS|fLaC|MZ)/.test(head.toString("latin1", 0, 8))) return false;
    try { new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true }); }
    catch { return false; }
    return true;
  }
  return ext === "pdf" ? head.toString("ascii", 0, 4) === "%PDF" :
    rich.includes(ext) && head.length >= 2 && head.readUInt16BE(0) === 0x504b;
}

function createPersonal(root, makeSoma = personalSoma) {
  const work = path.join(root, "Data", "Personal");
  const soma = makeSoma(root, work);
  const file = doc => path.join(work, relative(doc));
  const catalog = path.join(work, "catalog.sqlite");
  let initialized, worker, timer;
  const incoming = new Set();

  // Short transactions only. Never hold a database connection while uploading,
  // running a model or waiting for the user to reconnect a removable drive.
  function withCatalog(fn) {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(catalog, { timeout: 3000 });
    try {
      db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
      const value = fn(db);
      db.exec("COMMIT");
      return value;
    } finally { db.close(); }
  }

  async function initialize() {
    await fs.access(path.join(root, "Models"));
    for (const name of ["Data", "Data/Personal", ...["ai","stored","search","incoming"].map(n => "Data/Personal/" + n)]) {
      const folder = path.join(root, name);
      await fs.mkdir(folder, { recursive: true });
      check(!(await fs.lstat(folder)).isSymbolicLink());
    }
    withCatalog(db => {
      db.exec("CREATE TABLE IF NOT EXISTS files (" +
      "id TEXT PRIMARY KEY, hash TEXT UNIQUE, filename TEXT, folder TEXT, ext TEXT, size INTEGER," +
      "added TEXT, policy TEXT, status TEXT, error TEXT DEFAULT '');" +
      "CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY,title TEXT,description TEXT);" +
      "CREATE TABLE IF NOT EXISTS membership (doc TEXT REFERENCES files(id) ON DELETE CASCADE," +
      "collection TEXT REFERENCES groups(id) ON DELETE CASCADE, PRIMARY KEY(doc,collection));");
      if (!db.prepare("PRAGMA table_info(files)").all().some(column => column.name === "displayName"))
        db.exec("ALTER TABLE files ADD COLUMN displayName TEXT");
    });
    for (const name of await fs.readdir(path.join(work, "incoming"))) {
      if (!/^[a-f0-9-]{36}\.part$/.test(name)) continue;
      const partial = path.join(work, "incoming", name);
      // A second Studio process may still be streaming a transfer.
      if (Date.now() - (await fs.stat(partial)).mtimeMs > 86400000) await fs.rm(partial, { force: true });
    }
    schedule();
  }

  async function ready() {
    initialized ||= initialize().catch(error => { initialized = null; throw error; });
    await initialized;
    await fs.access(catalog);
    if (workerError) schedule();
  }

  function snapshot() {
    return withCatalog(db => {
      const docs = db.prepare("SELECT * FROM files ORDER BY added DESC").all();
      const byId = new Map(docs.map(d => [d.id, Object.assign(d, { groups: [], title: d.displayName || d.filename, url: fileUrl(d.id) })]));
      for (const row of db.prepare("SELECT * FROM membership").all()) byId.get(row.doc).groups.push(row.collection);
      return { groups: db.prepare("SELECT * FROM groups ORDER BY title COLLATE NOCASE").all(), docs };
    });
  }

  async function capacity() {
    const info = await fs.statfs(work);
    return info.bavail * info.bsize;
  }

  async function list(chat = false) {
    await ready();
    const { groups, docs } = snapshot();
    const active = docs.filter(d => !d.status.startsWith("delet"));
    const grouped = new Map(groups.map(g => [g.id, []]));
    for (const doc of active) for (const id of doc.groups) grouped.get(id)?.push(doc);
    const libraries = [{ id: all, title: "My documents", description: "" }, ...groups].map(group => {
      const files = group.id === all ? active : grouped.get(group.id);
      const eligible = files.filter(d => d.status === "ai").length;
      return { ...group, provider: "personal", type: group.id === all ? "personal" : "collection",
        searchable: chat ? !!eligible : files.some(d => ["ai","ready","partial"].includes(d.status)),
        eligible, ...(chat ? {} : { files }) };
    });
    return { libraries, free: await capacity(), formats: { text, rich, opaque },
      pending: docs.some(d => ["queued","deleting"].includes(d.status)),
      cleanup: docs.filter(d => d.status === "deleteFailed").map(d => ({id:d.id, filename:d.filename})),
      warnings: workerError ? ["Processing interrupted. Check available space and reconnect the drive."] : [] };
  }

  function assign(db, id, groups, replace) {
    check(Array.isArray(groups) && groups.every(g => typeof g === "string" &&
      db.prepare("SELECT 1 FROM groups WHERE id=?").get(g)), "Collection unavailable. Refresh and try again.");
    if (replace) db.prepare("DELETE FROM membership WHERE doc=?").run(id);
    const add = db.prepare("INSERT OR IGNORE INTO membership VALUES(?,?)");
    for (const g of groups) add.run(id, g);
  }

  async function upload(stream, { filename, displayName: name = "", folder = "", groups = [], policy }, size) {
    const label = displayName(name);
    await ready();
    check(typeof filename === "string" && filename.length <= 255 && !/[<>:"/\\|?*\x00-\x1f]/.test(filename)
      && !/[. ]$/.test(filename) && !/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(filename), "Unsupported filename.");
    check(typeof folder === "string" && folder.length <= 2048 && !/(^|\/)\.\.?(\/|$)|[:\\\x00-\x1f]|^\//.test(folder));
    const ext = path.extname(filename).slice(1).toLowerCase();
    check([...text, ...rich, ...opaque].includes(ext), "This file type is not supported.");
    check(["stored","search","ai"].includes(policy));
    check(Number.isSafeInteger(size) && size >= 0);
    check(incoming.size < 2, "Another import is underway. Try again shortly.");
    check(await capacity() > size + 1024 * 1024, "Not enough room on the drive.");
    const id = randomUUID();
    const temp = path.join(work, "incoming", id + ".part");
    incoming.add(id);
    try {
      const hash = createHash("sha256");
      let bytes = 0, head = Buffer.alloc(0);
      await pipeline(stream, new Transform({ transform(chunk, _, next) {
        bytes += chunk.length;
        if (bytes > size) return next(new UserError("File size changed. Select it again."));
        hash.update(chunk);
        if (head.length < 8192) head = Buffer.concat([head, chunk.subarray(0, 8192 - head.length)]);
        next(null, chunk);
      }}), createWriteStream(temp, { flags: "wx" }));
      check(bytes === size, "Transfer interrupted. Select the file again.");
      const digest = hash.digest("hex");
      const limited = policy !== "stored" && !formatAllowed(ext, size, head);
      if (limited) policy = "stored";
      const status = policy === "stored" ? "stored" : "queued";
      const result = withCatalog(db => {
        const existing = db.prepare("SELECT * FROM files WHERE hash=?").get(digest);
        // A duplicate can add memberships, but only the first import chooses
        // the access policy. A new filename must never grant AI access.
        if (existing) {
          check(!existing.status.startsWith("delet"), "Finish removing the earlier copy first.");
          check(require("node:fs").existsSync(file(existing)), "Existing library copy missing. Check the drive before importing again.");
          assign(db, existing.id, groups, false);
          return { id: existing.id, duplicate: existing.displayName || existing.filename, policy: existing.policy };
        }
        db.prepare("INSERT INTO files(id,hash,filename,folder,ext,size,added,policy,status,displayName) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(id, digest, filename, folder, ext, size, new Date().toISOString(), policy, status, label);
        assign(db, id, groups, false);
        // Atomic publication on the same drive after a complete streamed copy.
        require("node:fs").renameSync(temp, file({id, policy, ext}));
        return { id, policy, limited };
      });
      if (!result.duplicate && status === "queued") schedule();
      return result;
    } finally {
      incoming.delete(id);
      await fs.rm(temp, { force: true });
    }
  }

  async function change({ op, id, title, description = "", groups, docs }) {
    await ready();
    const result = withCatalog(db => {
      if (op === "create" || op === "edit") {
        check(typeof title === "string" && title.trim() && title.length <= 120 &&
          typeof description === "string" && description.length <= 1000, "Enter a collection name.");
        if (op === "create") {
          id = "personal:" + randomUUID();
          db.prepare("INSERT INTO groups VALUES(?,?,?)").run(id, title.trim(), description.trim());
        } else {
          check(db.prepare("UPDATE groups SET title=?,description=? WHERE id=?").run(title.trim(), description.trim(), id).changes);
        }
        if (docs !== undefined) {
          check(Array.isArray(docs));
          db.prepare("DELETE FROM membership WHERE collection=?").run(id);
          for (const doc of docs) assign(db, doc, [id], false);
        }
      } else if (op === "removeGroup") {
        check(db.prepare("DELETE FROM groups WHERE id=?").run(id).changes);
      } else {
        const doc = db.prepare("SELECT * FROM files WHERE id=?").get(id);
        check(doc, "This document is no longer available.");
        if (op === "rename") {
          check(!doc.status.startsWith("delet"), "This document is being removed.");
          const label = displayName(title);
          db.prepare("UPDATE files SET displayName=? WHERE id=?").run(label, id);
          return { id, title: label || doc.filename };
        } else if (op === "delete") {
          db.prepare("UPDATE files SET status='deleting' WHERE id=?").run(id);
        } else if (op === "retry" && ["failed","partial"].includes(doc.status)) {
          const now = new Date();
          require("node:fs").utimesSync(file(doc), now, now);
          db.prepare("UPDATE files SET status='queued',error='' WHERE id=?").run(id);
        } else {
          check(op === "assign" && !doc.status.startsWith("delet"));
          assign(db, id, groups, true);
        }
      }
      return { id };
    });
    if (op === "delete" || op === "retry") schedule();
    return result;
  }

  let workerError = false;
  function schedule() {
    if (!timer && !worker) timer = setTimeout(() => drain().catch(() => { workerError = true; }), 400);
  }

  async function drain() {
    clearTimeout(timer);
    timer = null;
    if (worker) return worker;
    workerError = false;
    worker = (async () => {
      for (;;) {
        const batch = snapshot().docs.filter(d => ["queued","deleting"].includes(d.status));
        if (!batch.length) return;
        await processBatch(batch);
      }
    })().finally(() => { worker = null; });
    return worker;
  }

  async function approvedFiles() {
    const approved = { search: [], ai: [] };
    for (const doc of snapshot().docs) {
      if (doc.policy === "stored" || doc.status.startsWith("delet")) continue;
      const source = file(doc);
      try {
        const stat = await fs.lstat(source);
        if (!stat.isFile() || stat.size !== doc.size || await fs.realpath(source) !== source) continue;
        // A replacement at an approved path has not itself been approved.
        const hash = createHash("sha256");
        for await (const chunk of require("node:fs").createReadStream(source)) hash.update(chunk);
        if (hash.digest("hex") === doc.hash) approved[doc.policy].push(path.basename(source));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return approved;
  }

  async function processBatch(batch) {
    const removed = batch.filter(d => d.status === "deleting");
    const failures = new Set();
    for (const doc of removed) {
      try { await fs.rm(file(doc), { force: true }); }
      catch { failures.add(doc.id); }
    }
    let rows, cleaned = false;
    try {
      if (batch.some(d => d.policy !== "stored")) {
        await soma.scan(await approvedFiles());
        if (removed.some(d => d.policy !== "stored")) {
          await soma.clean();
          await soma.clearCache();
          cleaned = true;
        }
        if (batch.some(d => d.status === "queued" && rich.includes(d.ext))) {
          try { await soma.extract(); } finally { await soma.clearCache(); }
        }
        if (batch.some(d => d.status === "queued" && d.policy === "ai")) await soma.embed();
      }
    } catch { /* Verify committed work per document, even after a partial batch. */ }
    try { rows = soma.states(batch); } catch { rows = new Map(); cleaned = false; }
    withCatalog(db => {
      // The user may have requested deletion while SOMA was running.
      // Publish results only if the document is still in its original state.
      const update = db.prepare("UPDATE files SET status=?,error=? WHERE id=? AND status=?");
      for (const doc of batch) {
        const row = rows.get(relative(doc));
        if (doc.status === "deleting") {
          if (!failures.has(doc.id) && (doc.policy === "stored" || (cleaned && !row))) {
            db.prepare("DELETE FROM files WHERE id=?").run(doc.id);
          } else update.run("deleteFailed", "Cleanup incomplete", doc.id, doc.status);
          continue;
        }
        const ready = row?.source_hash === doc.hash && row.extraction_status === "ready" && row.chars;
        const status = !ready ? "failed" : doc.policy === "search" ? "ready" :
          row.chunks > 0 && row.chunks === row.vectors ? "ai" : "partial";
        const message = status === "failed" ? "No searchable text. Check for scans, protection, encoding or missing local tools." :
          status === "partial" ? "Search works. AI preparation did not finish." : "";
        update.run(status, message, doc.id, doc.status);
      }
    });
  }

  function scope(ids, ai) {
    const { groups, docs } = snapshot();
    check(ids.length && ids.every(id => id === all || groups.some(g => g.id === id)),
      "Personal collection unavailable. Refresh your sources.");
    return new Map(docs.filter(d => (ids.includes(all) || d.groups.some(id => ids.includes(id))) &&
      (ai ? d.status === "ai" && d.policy === "ai" : ["search","ai"].includes(d.policy) && ["ai","ready","partial"].includes(d.status)))
      .map(d => ["soma://" + relative(d), d]));
  }

  async function lookup(query, ids, ai = false) {
    await ready();
    const allowed = scope(ids, ai);
    check(!ai || allowed.size, "No documents are available to AI in this selection.");
    if (!allowed.size) return [];
    const limit = ai ? 4 : 100;
    // Logical collections share an index. Widen until enough permitted matches
    // are found. Never include other hits in excerpts, citations or prompts.
    let hits, count = limit;
    do {
      hits = await soma.search(query, ai, count);
      if (hits.length < count || hits.filter(h => allowed.has(h.virtualPath)).length >= limit || count >= 4096) break;
      count = Math.min(count * 2, 4096);
    } while (true);
    // Membership can change during retrieval. Only return documents allowed
    // both when the query started and when SOMA returned its candidates.
    const current = scope(ids, ai);
    const candidates = hits.filter(h => allowed.has(h.virtualPath) && current.has(h.virtualPath) && h.snippet)
      .slice(0, limit);
    const indexed = soma.states(candidates.map(h => current.get(h.virtualPath)));
    // Share a character budget across PDF matches. Once spent, subsequent
    // hits still contribute their original snippets and citations.
    let expansionBudget = 9000;
    const results = [];
    const seen = new Set();
    for (const hit of candidates) {
      const doc = current.get(hit.virtualPath);
      if (seen.has(doc.id) || indexed.get(relative(doc))?.source_hash !== doc.hash) continue;
      seen.add(doc.id);
      const source = { provider: "personal", library: ids.find(id => id === all || doc.groups.includes(id)),
        title: doc.title, url: doc.url };
      let excerpt = hit.snippet;
      if (ai && doc.ext === "pdf" && expansionBudget >= 2000) {
        const passage = soma.passage?.(doc, query);
        if (passage) {
          const offset = Math.max(0, Math.floor((passage.length - expansionBudget) / 2));
          excerpt = passage.slice(offset, offset + expansionBudget);
          expansionBudget -= excerpt.length;
        }
      }
      results.push(ai ? { source, heading: "Personal document: " + doc.title, excerpt } :
        { ...source, excerpt, passages: [{ excerpt, line: hit.line }] });
      if (results.length === limit) break;
    }
    return results;
  }

  async function handle(req,res,json,readJson) {
    try {
      await ready();
      if (req.method === "GET" && req.url === prefix) return json(res,200,await list());
      const match = /^\/api\/library\/personal\/file\/([a-f0-9-]{36})(\?download)?$/.exec(req.url);
      if (req.method === "GET" && match) {
        const doc = withCatalog(db => db.prepare("SELECT * FROM files WHERE id=?").get(match[1]));
        if (!doc || doc.status.startsWith("delet")) return json(res,404,{error:"This personal document is no longer available."});
        const source = file(doc);
        check((await fs.lstat(source)).isFile() && await fs.realpath(source) === source);
        const mime = doc.ext === "pdf" ? "application/pdf" : text.includes(doc.ext) ? "text/plain; charset=utf-8" : "";
        const disposition = match[2] || !mime ? "attachment" : "inline";
        const handle = await fs.open(source,"r");
        res.writeHead(200, { "Content-Type": mime || "application/octet-stream",
          "Content-Disposition": disposition + "; filename*=UTF-8''" + encodeURIComponent(doc.filename).replace(/'/g,"%27"),
          "X-Content-Type-Options":"nosniff", "Content-Length": doc.size });
        return await pipeline(handle.createReadStream(),res);
      }
      if (req.method === "POST" && req.url === prefix + "/upload") {
        const meta = JSON.parse(decodeURIComponent(req.headers["x-library-file"]));
        return json(res,200,await upload(req,meta,Number(req.headers["content-length"])));
      }
      if (req.method === "POST" && req.url === prefix) {
        const body = await readJson(req,res);
        if (body) return json(res,200,await change(body));
        return;
      }
      return json(res,404,{error:"Unknown personal library action."});
    } catch (error) {
      if (!res.headersSent) return json(res,400,{ error: formatError(error) });
    }
  }
  // A status poll must not initialize a workspace or start queued imports.
  async function readCatalog(empty, read) {
    await fs.access(path.join(root, "Models"));
    try { await fs.access(catalog); }
    catch (error) {
      if (error.code === "ENOENT") return empty;
      throw error;
    }
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(catalog, { readOnly: true });
    try { return await read(db); }
    finally { db.close(); }
  }

  function documentCount() {
    return readCatalog(0, db => db.prepare("SELECT count(*) AS n FROM files WHERE status NOT LIKE 'delet%'").get().n);
  }

  function health() {
    return readCatalog({ state: "empty", eligible: 0 }, async db => {
      const { eligible, pending, failed } = db.prepare(`SELECT
        count(*) FILTER (WHERE status='ai' AND policy='ai') eligible,
        count(*) FILTER (WHERE status IN ('queued','deleting')) pending,
        count(*) FILTER (WHERE status IN ('failed','partial','deleteFailed')) failed FROM files`).get();
      if (eligible) await fs.access(path.join(work, ".soma", "local.sqlite"));
      return { state: failed || pending || workerError ? "limited" : eligible ? "ready" : "empty", eligible, pending, failed };
    });
  }
  return { list, change, upload, lookup, handle, drain, health, documentCount, busy: () => Boolean(timer || worker || incoming.size) };
}

const personal = createPersonal(path.resolve(process.env.PEPPER_ROOT || path.join(__dirname,"../../..")));
module.exports = { createPersonal, personal };
