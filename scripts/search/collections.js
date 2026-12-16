const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

async function soma(command, args = [], options = {}, timeout) {
  try {
    const response = await fetch("http://127.0.0.1:15422/api/run", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout ?? (["project.list", "status"].includes(command) ? 5000 : 90000)),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, args, options }),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (!result.success) throw new Error();
    return result.data;
  } catch {
    throw new Error("Document search unavailable. Check that SOMA is running and refresh Library.");
  }
}

// Reuse a catalog check for previews only while the same regular file is
// present and unchanged. Refresh, opening originals and chat always rehash.
const previews = new Map();
async function snapshot(file) {
  if (await fs.realpath(file) !== file) throw Error("Invalid file.");
  const stat = await fs.stat(file, { bigint: true });
  if (!stat.isFile()) throw Error("Invalid file.");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

async function checkPreview(root, record, refresh = false) {
  const file = path.join(root, record.path);
  const before = await snapshot(file);
  const previous = previews.get(file);
  if (!refresh && previous?.digest === record.sha256 && previous.snapshot === before) return;
  await verifiedFile(root, record.path, record.sha256);
  if (before !== await snapshot(file)) throw Error("File changed.");
  if (previews.size >= 4096) previews.delete(previews.keys().next().value);
  previews.set(file, { digest: record.sha256, snapshot: before });
}

async function verifiedFile(root, relative, digest) {
  const file = path.join(root, relative);
  if (await fs.realpath(file) !== file || !(await fs.stat(file)).isFile()) throw new Error("Invalid file.");
  const bytes = await fs.readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== digest.toLowerCase()) throw new Error("File changed.");
  return bytes;
}

// Only local, explicitly approved manifests may describe a project. Never accept a client path.
async function readCollection(project, digest) {
  const id = project.name;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !path.isAbsolute(project.root) ||
      /^[\\/]{2}/.test(project.root)) throw new Error("Invalid project.");
  const root = path.dirname(path.normalize(project.root));
  if (path.basename(root) !== id || path.basename(project.root) !== "documents" ||
      await fs.realpath(root) !== root) throw new Error("Unexpected project root.");
  const manifest = JSON.parse(await verifiedFile(root, "collection.json", digest));
  if (manifest.id !== id || manifest.schemaVersion !== 1 || manifest.type !== "curated" ||
      !manifest.name || !Array.isArray(manifest.documents)) throw new Error("Invalid manifest.");
  const files = new Map();
  for (const role of ["documents", "resources"]) {
    for (const record of manifest[role]) {
      if (!record.path.startsWith(role + "/") || !/^(documents|resources)\/[\w .-]+\.pdf$/i.test(record.path)
          || files.has(record.path)) throw new Error("Invalid PDF path.");
      const url = "/api/library/pdf/" + id + "/" + record.sha256.toLowerCase() + ".pdf";
      files.set(record.path, { ...record, url, role });
    }
  }
  return { root, manifest, files };
}

async function collections(ids) {
  const config = process.env.PEPPER_COLLECTION_HASHES ||
    path.resolve(__dirname, "../../../Data/collection-hashes.json");
  let trusted;
  try {
    trusted = JSON.parse(await fs.readFile(config, "utf8"));
  } catch {
    throw new Error("No verified document inventory. Check the Pepper launcher.");
  }
  // The catalog can show index progress. Opening a PDF only requires its approved project.
  const { projects } = ids ? await soma("project.list") :
    await soma("status").catch(() => soma("project.list"));
  const entries = [];
  const warnings = [];
  for (const [id, digest] of Object.entries(trusted)) {
    if (ids && !ids.includes(id)) continue;
    const matching = projects.filter(project => project.name === id);
    try {
      if (matching.length !== 1) throw new Error();
      const collection = await readCollection(matching[0], digest);
      entries.push({ ...collection, stats: matching[0].stats });
    } catch {
      warnings.push("A collection is unavailable or has changed. Check the drive and refresh Library.");
    }
  }
  if (ids && entries.length !== ids.length) throw new Error("Selected collection unavailable. Refresh Library.");
  return { entries, warnings };
}

async function listCollections(refresh = true) {
  const { entries, warnings } = await collections();
  const libraries = [];
  for (const { root, manifest: m, files, stats } of entries) {
    try {
      for (const file of files.values()) await checkPreview(root, file, refresh);
      const hasCounts = Number.isInteger(stats?.lexical);
      if (hasCounts && (stats.lexical !== m.documents.length || stats.pending || stats.failed)) {
        warnings.push(m.name + " - " + stats.lexical + " of " + m.documents.length +
          " PDFs indexed, " + (stats.pending || 0) + " pending, " + (stats.failed || 0) + " failed. Refresh after indexing.");
      }
      libraries.push({
        id: "soma:" + m.id, title: m.name, provider: "soma", searchable: m.documents.length > 0 && (!hasCounts || stats.lexical > 0),
        indexed: hasCounts ? stats.lexical : undefined,
        type: m.type, description: m.description, topics: m.topics, questions: m.exampleQuestions,
        region: m.region, language: m.language,
        files: [...files.values()].map(({ title, publisher, url, role, path, pages, bytes }) =>
          ({ title, publisher, url, role, pages, bytes, filename: path.split("/")[1] })),
      });
    } catch {
      warnings.push("Missing or changed PDF in " + m.name + ".");
    }
  }
  return { libraries, warnings };
}

async function openPdf(url) {
  const match = /^\/api\/library\/pdf\/([a-z0-9-]+)\/([a-f0-9]{64})\.pdf$/.exec(url);
  if (!match) throw new Error("Invalid PDF link.");
  const { entries: [collection] } = await collections([match[1]]);
  const file = [...collection.files.values()].find(f => f.url === url);
  return verifiedFile(collection.root, file.path, file.sha256);
}

// Bind each index result back to its reviewed manifest before exposing any text.
function matchedFile(hit, collection) {
  const { manifest, files } = collection;
  const prefix = "soma://" + manifest.id + "/";
  const file = hit.virtualPath.startsWith(prefix) && files.get("documents/" + hit.virtualPath.slice(prefix.length));
  if (!file || hit.context !== manifest.retrievalContext) throw new Error("Unexpected collection result. Check the SOMA index.");
  return file;
}

async function lookupDocuments(query, ids, warnings) {
  const { entries } = await collections(ids);
  const byId = new Map(entries.map(entry => [entry.manifest.id, entry]));
  // Request only the indexed snippets. Never omit the project restriction.
  if (!byId.size) return [];
  const { results } = await soma("search.lexical", [query], {
    project: [...byId.keys()], limit: 100, format: "json",
  });
  if (results.length >= 100) warnings.push("Showing the top document matches. Narrow your search for more detail.");
  const grouped = new Map();
  for (const hit of results) {
    const entry = byId.get(hit.virtualPath?.split("/")[2]);
    if (!entry) throw Error("Unexpected collection result.");
    const file = matchedFile(hit, entry);
    if (!grouped.has(file.url)) {
      try {
        await checkPreview(entry.root, file);
      } catch {
        warnings.push("A source PDF changed or is missing. Refresh Library.");
        continue;
      }
      grouped.set(file.url, {
        provider: "soma", library: "soma:" + entry.manifest.id, url: file.url,
        title: file.title, passages: [],
      });
    }
    const source = grouped.get(file.url);
    const excerpt = hit.snippet?.replace(/\s+/g, " ").trim().slice(0, 750);
    if (!excerpt || source.passages.some(item => item.excerpt === excerpt)) continue;
    const line = Number.isInteger(hit.line) && hit.line > 0 ? hit.line : undefined;
    source.passages.push({ excerpt, line });
    source.excerpt ??= excerpt;
  }
  return [...grouped.values()];
}

async function searchCollections(query, ids, warnings) {
  const { entries } = await collections(ids);
  const passages = [];
  // Give every selected project a chance, even if another dominates the ranking.
  for (const entry of entries) {
    const { root, manifest } = entry;
    const id = manifest.id;
    const options = {
      project: [id], limit: ids.length > 2 ? 1 : 2, format: "json", full: true,
    };
    // Keep each collection's citation budget. If SOMA cannot complete the
    // hybrid query, retry with the same collection scope and vector search.
    let results;
    try {
      ({ results } = await soma("search.hybrid", [query], options));
      if (!Array.isArray(results)) throw new Error("Invalid hybrid search results.");
    } catch {
      ({ results } = await soma("search.vector", [query], options));
      if (!Array.isArray(results)) throw new Error("Invalid vector search results.");
      warnings.push("Hybrid search was unavailable for " + manifest.name + ". Used semantic search.");
    }
    for (const hit of results) {
      const file = matchedFile(hit, entry);
      try {
        await verifiedFile(root, file.path, file.sha256);
      } catch {
        throw new Error("A source PDF changed or is missing. Check " + manifest.name + ".");
      }
      // A line is a location in extracted text, never a PDF page number.
      const lines = hit.body.split("\n");
      const line = hit.line - 1;
      if (!Number.isInteger(line) || line < 0 || line >= lines.length) continue;
      const before = lines.slice(Math.max(0, line - 6), line).join("\n").slice(-350);
      const after = lines.slice(line, line + 15).join("\n").slice(0, 900);
      passages.push({
        heading: "Collection: " + manifest.name + "\nDocument: " + file.title + "\nPublisher: " + file.publisher,
        source: { provider: "soma", library: "soma:" + id, url: file.url,
          title: file.title + " — " + file.publisher + " · " + manifest.name },
        excerpt: (before + "\n" + after).trim(),
      });
    }
  }
  return passages;
}

async function collectionHealth() {
  const { libraries, warnings } = await listCollections(false);
  const ids = libraries.filter(b => b.searchable).map(b => b.id.slice(5));
  if (ids.length) {
    const result = await soma("search.lexical", ["water"], {project: ids, limit: 1, format: "json"}, 6000);
    if (!Array.isArray(result.results)) throw new Error("Invalid document search response.");
  }
  return { state: !libraries.length ? "unavailable" : warnings.length || libraries.some(b => b.indexed == null) ? "limited" : "ready",
    count: libraries.length, indexed: libraries.reduce((n,b) => n + (b.indexed || 0), 0), warnings };
}

module.exports = { listCollections, searchCollections, lookupDocuments, openPdf, collectionHealth };
