const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);

// SOMA's local workspace must be separate from the curated server. Never use
// sync (embeds all projects) or system scan (resets the entire database).
// Only catalog-approved filenames are eligible. A folder-wide glob would
// silently index files copied to the drive outside the import dialog.
function config(approved) {
  return [
    "version: 1", "projects:",
    ...["search", "ai"].flatMap(name => {
      const files = approved[name];
      if (!files.every(file => /^[a-f0-9-]{36}\.[a-z]+$/.test(file))) throw Error("Invalid document path.");
      return [
        "- name: " + name, "  root: ./" + name,
        "  include: " + JSON.stringify(files.length ? files : ["**/*"]),
        // SOMA may treat an empty include list as an unrestricted project.
        "  exclude: " + (files.length ? "[]" : "['**/*']"),
        "  default-search: " + (name === "search"), "  ignore-files: false",
      ];
    }), "context: []", "",
  ].join("\n");
}

// The 0.10.9 maintenance CLI tries to provision missing artifacts. Fail closed
// on incomplete portable installations before starting extract or embed.
const assets = [
  "embed/b5ce9d/embeddinggemma-300M-Q8_0.gguf", "expand/000dfb/qmd-query-expansion-1.7B-q4_k_m.gguf",
  "ffmpeg/113ade/ffmpeg.exe", "llama-server/4f3e6f/llama-server.exe",
  "ocr-cleanup/2fde00/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf", "pandoc/4725a1/pandoc.exe",
  "pdfium/369819/opencc-rs.exe", "rapidocr/d61866/rapidocr.exe",
  "rerank/22c997/qwen3-reranker-0.6b-q8_0.gguf", "vision/66358c/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
  "vision-mmproj/256f3a/mmproj-Qwen3VL-4B-Instruct-F16.gguf",
  "whisper/af5377/whisperfile", "whisper-base-model/60ed5b/ggml-base.bin",
];

// SOMA's display snippet can be a single heading. Rank the indexed chunks
// within an already authorized vector hit and include adjacent instructions.
function expandedPassage(db, doc, query) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const terms = [...new Set(words.filter(w => w.length >= 3 &&
    !/^(the|for|and|how|what|when|where|why|can|does|tell|with|this|that|from|best|please|about|are|you|should)$/.test(w)))].slice(0, 12);
  if (terms.length < 2) return;
  const chunks = db.prepare("SELECT c.content_hash,c.char_start_offset,c.char_end_offset,c.body " +
    "FROM documents d JOIN chunks c USING(content_hash) WHERE d.project_name='ai' AND d.path=? AND d.source_hash=?");
  let best, high = 0;
  for (const row of chunks.iterate(doc.id + "." + doc.ext, doc.hash)) {
    const text = row.body.toLowerCase().replace(/\s+/g, " ");
    const counts = terms.map(w => text.split(w).length - 1);
    const coverage = counts.filter(Boolean).length;
    // A recurring publication header alone is weak evidence. Keep SOMA's
    // semantic snippet when there isn't a close lexical match.
    if (coverage < Math.ceil(terms.length * 0.8)) continue;
    const pairs = terms.slice(1).filter((w,i) => text.includes(terms[i] + " " + w)).length;
    const score = coverage * 4 + pairs * 5 + counts.reduce((sum,n) => sum + Math.log2(1 + n), 0);
    if (score > high) { best = row; high = score; }
  }
  if (!best) return;
  const start = Math.max(0, best.char_start_offset - 1500);
  const length = Math.min(6200, best.char_end_offset - start + 1800);
  return db.prepare("SELECT substr(body,?,?) AS passage FROM contents WHERE content_hash=?")
    .get(start + 1, length, best.content_hash)?.passage?.trim();
}

function personalSoma(root, work) {
  const runtime = path.join(root, "SOMA");
  const data = path.join(runtime, "soma-data");
  const state = path.join(work, "state");
  const temp = path.join(work, "temp");
  const database = path.join(work, ".soma", "local.sqlite");
  async function run(...args) {
    const { stdout } = await exec(path.join(runtime, "soma-windows-x64.exe"), args, {
      cwd: work, windowsHide: true, timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, XDG_DATA_HOME: data, XDG_STATE_HOME: state,
        XDG_CONFIG_HOME: state, XDG_CACHE_HOME: state, TEMP: temp, TMP: temp, NO_COLOR: "1" },
    });
    return stdout;
  }

  async function scan(approved) {
    await fs.mkdir(temp, { recursive: true });
    await fs.mkdir(path.dirname(database), { recursive: true });
    // Only these fixed roots can be indexed. Regenerate from portable paths.
    const file = path.join(work, ".soma", "local.yml");
    await fs.writeFile(file + ".new", config(approved));
    await fs.rename(file + ".new", file);
    await run("project", "update", "--default-search", "search");
  }

  function states(batch = []) {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const get = db.prepare(
        "SELECT d.path,d.project_name,d.source_hash,d.extraction_status," +
        " length(trim(c.body, char(9,10,13,32))) AS chars," +
        " (SELECT count(*) FROM chunks WHERE content_hash=d.content_hash) AS chunks," +
        " (SELECT count(*) FROM embeddings WHERE document_id=d.id) AS vectors" +
        " FROM documents d LEFT JOIN contents c ON d.content_hash=c.content_hash" +
        " WHERE d.project_name=? AND d.path=?"
      );
      const rows = batch.map(doc => get.get(doc.policy, doc.id + "." + doc.ext)).filter(Boolean);
      // Pandoc may return only a sheet heading and table rules for an
      // unreadable workbook. Do not advertise those as searchable cells.
      const workbooks = new Set(batch.filter(d => d.ext === "xlsx").map(d => d.id + ".xlsx"));
      const sheet = db.prepare("SELECT substr(body,1,65536) AS sample,length(body) AS size " +
        "FROM contents JOIN documents USING(content_hash) WHERE project_name=? AND path=?");
      for (const row of rows) {
        if (!workbooks.has(row.path) || !row.chars) continue;
        const { sample, size } = sheet.get(row.project_name, row.path);
        if (size <= 65536 && !/[\p{L}\p{N}]/u.test(sample.replace(/^## .*\{#sheet-\d+\}\s*$/gm, ""))) row.chars = 0;
      }
      return new Map(rows.map(row => [row.project_name + "/" + row.path, row]));
    } finally { db.close(); }
  }

  async function prepare(...args) {
    await Promise.all(assets.map(file => fs.access(path.join(data, "soma/live", file))));
    await run("system", ...args);
  }

  async function clearCache() {
    // Dedicated, rebuildable extraction cache only. Never touch curated state.
    const cache = path.join(state, "soma/caches/cache.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await fs.rm(cache + suffix, { force: true });
    }
  }

  // At most one query model process at a time, even with multiple chat tabs.
  let queries = Promise.resolve();
  function search(...args) {
    const job = queries.then(() => queryIndex(...args));
    queries = job.catch(() => {});
    return job;
  }
  async function queryIndex(query, ai, limit) {
    const projects = ai ? ["-p", "ai"] : ["-p", "search", "-p", "ai"];
    const json = await run("search", ai ? "vector" : "lexical", ...projects,
      "--limit", String(limit), "--format", "json", "--", query);
    return JSON.parse(json).results || [];
  }
  function passage(doc, query) {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(database, { readOnly: true });
    try { return expandedPassage(db, doc, query); }
    finally { db.close(); }
  }
  return { scan, states, search, passage, clearCache, extract: () => prepare("extract"),
    embed: () => prepare("embed", "-p", "ai"), clean: () => run("system", "clean") };
}
module.exports = { personalSoma, expandedPassage };
