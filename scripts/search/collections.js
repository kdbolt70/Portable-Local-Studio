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
  // Large reference books should not require a full PDF buffer just to list them.
  const hash = createHash("sha256");
  for await (const chunk of require("node:fs").createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== record.sha256.toLowerCase()) throw Error("File changed.");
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
  return readManifest(root, id, digest);
}

async function readManifest(root, id, digest) {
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

async function collections(ids, browse = false) {
  const config = process.env.PEPPER_COLLECTION_HASHES ||
    path.resolve(__dirname, "../../../Data/collection-hashes.json");
  let trusted;
  try {
    trusted = JSON.parse(await fs.readFile(config, "utf8"));
  } catch {
    throw new Error("No verified document inventory. Check the Pepper launcher.");
  }
  const entries = [];
  const warnings = [];
  // Only catalog and file requests can consult the separate browse-only inventory.
  const views = [];
  if (browse) {
    const data = path.dirname(config);
    try {
      const inventory = JSON.parse(await fs.readFile(path.join(data, "collection-views.json"), "utf8"));
      for (const [id, digest] of Object.entries(inventory)) {
        if (ids && !ids.includes(id)) continue;
        try {
          if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || Object.hasOwn(trusted,id)) throw Error();
          const root = path.resolve(data, "../Knowledge/Documents", id);
          const view = await readManifest(root,id,digest);
          if (view.manifest.documents.length || !view.files.size) throw Error();
          views.push({...view, stats:{lexical:0}});
        } catch { warnings.push("A browse-only collection is unavailable or has changed."); }
      }
    } catch (error) {
      if (error.code !== "ENOENT") warnings.push("Check the browse-only inventory.");
    }
  }
  let projects = [];
  if (Object.keys(trusted).some(id => !ids || ids.includes(id))) {
    try {
      ({ projects } = ids ? await soma("project.list") :
        await soma("status").catch(() => soma("project.list")));
    } catch (error) {
      if (!views.length) throw error;
      warnings.push(error.message);
      trusted = {};
    }
  }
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
  entries.push(...views);
  if (ids && entries.length !== ids.length) throw new Error("Selected collection unavailable. Refresh Library.");
  return { entries, warnings };
}

// Home checks only approved manifest entries and file metadata. Full Library
// and original-file access still verify the contents independently.
async function collectionSummary(forSearch = false) {
  const { entries, warnings } = await collections(undefined, !forSearch);
  const libraries = [];
  for (const { root, manifest, files, stats } of entries) {
    if (!files.size) continue;
    if (forSearch) {
      // Only approved manifests participate. Verify individual PDFs on retrieval.
      if (manifest.documents.length && stats?.lexical !== 0) libraries.push({
        id: "soma:" + manifest.id, provider: "soma", type: manifest.type,
        title: manifest.name, description: manifest.description, count: manifest.documents.length,
        topics: manifest.topics, questions: manifest.exampleQuestions,
      });
      continue;
    }
    try {
      for (const record of files.values()) {
        const file = path.join(root, record.path);
        const stat = await fs.stat(file);
        if (!stat.isFile() || await fs.realpath(file) !== file ||
            (Number.isInteger(record.bytes) && record.bytes !== stat.size)) throw Error();
      }
      libraries.push({ id: "soma:" + manifest.id, provider: "soma", type: manifest.type,
        title: manifest.name, description: manifest.description, count: files.size });
    } catch { warnings.push("Collection unavailable."); }
  }
  return { libraries, warnings };
}

// Only expose reviewed metadata. File creation and retrieval dates do not
// establish a publication date, replacement, or expiry.
function referenceInfo(file) {
  const info = {};
  if (["archived", "outdated", "superseded"].includes(file.referenceStatus)) info.referenceStatus = file.referenceStatus;
  if (typeof file.editionOrMetadata === "string") info.editionOrMetadata = file.editionOrMetadata.slice(0, 160);
  return info;
}

async function listCollections(refresh = true) {
  const { entries, warnings } = await collections(undefined, true);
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
        files: [...files.values()].map(file => ({
          title: file.title, publisher: file.publisher, url: file.url, role: file.role,
          pages: file.pages, bytes: file.bytes, filename: file.path.split("/")[1], ...referenceInfo(file),
        })),
      });
    } catch {
      warnings.push("Missing or changed PDF in " + m.name + ".");
    }
  }
  return { libraries, warnings };
}

async function verifiedPdf(url) {
  const match = /^\/api\/library\/pdf\/([a-z0-9-]+)\/([a-f0-9]{64})\.pdf$/.exec(url);
  if (!match) throw new Error("Invalid PDF link.");
  const { entries: [collection] } = await collections([match[1]], true);
  const file = [...collection.files.values()].find(f => f.url === url);
  if (!file) throw new Error("Unknown PDF.");
  const bytes = await verifiedFile(collection.root, file.path, file.sha256);
  return {bytes,file,id:match[1]};
}

async function openPdf(url) {
  return (await verifiedPdf(url)).bytes;
}

async function readerSource(url) {
  const {file,id}=await verifiedPdf(url);
  if (file.role!=="documents") throw new Error("View-only PDF.");
  return {provider:"soma",library:"soma:"+id,title:file.title,pages:file.pages,...referenceInfo(file)};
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
        title: file.title, passages: [], ...referenceInfo(file),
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

// SOMA may locate a chapter or form rather than the relevant lines within it.
// Prefer a compact window with more of the question's distinctive words.
// Preserve the semantic hit on ties or when the question has no lexical match.
function evidenceLine(lines, hit, query) {
  const words = text => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter(word => word.length >= 4 && !/^(what|which|when|where|should|does|will|with|that|from|have|about|this|your|would|could|their|there)$/.test(word))
    .map(word => word.replace(/ies$/, "y").replace(/s$/, ""));
  const counts = new Map(words(query).map(word => [word, 0]));
  if (!counts.size) return hit;
  const matches = lines.map(line => {
    const found = new Set(words(line).filter(word => counts.has(word)));
    for (const word of found) counts.set(word, counts.get(word) + 1);
    return found;
  });
  const score = i => {
    const seen = new Set();
    let total = 0;
    for (let j = Math.max(0,i-4); j <= Math.min(lines.length-1,i+7); j++) {
      for (const word of matches[j]) {
        if (!seen.has(word)) total += 1 / counts.get(word) ** 2;
        seen.add(word);
      }
    }
    // Prefer to center the excerpt on the most distinctive term when
    // several adjacent windows cover the same words.
    for (const word of matches[i]) total += 0.1 / counts.get(word) ** 2;
    return total;
  };
  let best = hit, high = score(hit);
  for (let i = 0; i < lines.length; i++) {
    if (!matches[i].size) continue;
    const value = score(i);
    if (value > high + 0.01) { high = value; best = i; }
  }
  return best;
}

// Let a sentence crossing the character limit finish, without appending an
// unbounded paragraph. Keep list rows and original punctuation intact.
function excerptEnd(text, limit) {
  const tail = text.slice(limit, limit + 180);
  const end = /[.!?](?=\s|$)/.exec(tail);
  return text.slice(0, end && !/[.!?]\s*$/.test(text.slice(0, limit)) ? limit + end.index + 1 : limit);
}

async function searchCollections(query, ids, warnings, { hybrid = false, timeout } = {}) {
  const { entries } = await collections(ids);
  const passages = [];
  // Give every selected project a chance, even if another dominates the ranking.
  for (const entry of entries) {
    const { root, manifest } = entry;
    const id = manifest.id;
    const options = {
      project: [id], limit: ids.length > 2 ? 1 : 2, format: "json", full: true,
    };
    // Only an explicit hybrid request may start expansion and reranking.
    // A failed vector query must never escalate memory use.
    let results;
    if (hybrid === true) {
      try {
        ({ results } = await soma("search.hybrid", [query], options));
        if (!Array.isArray(results)) throw new Error("Invalid hybrid search results.");
      } catch {
        results = undefined;
        warnings.push("Hybrid search was unavailable for " + manifest.name + ". Used semantic search.");
      }
    }
    if (!results) {
      ({ results } = await soma("search.vector", [query], options, timeout));
      if (!Array.isArray(results)) throw new Error("Invalid vector search results.");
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
      const location = hit.line - 1;
      if (!Number.isInteger(location) || location < 0 || location >= lines.length) continue;
      const line = evidenceLine(lines, location, query);
      // Keep the original semantic context when a distant keyword match
      // adds evidence. An ellipsis distinguishes non-contiguous excerpts.
      const nearby = Math.abs(line - location) < 5;
      const before = lines.slice(Math.max(0, location - 6), location).join("\n").slice(-350);
      const after = excerptEnd(lines.slice(location, location + 23).join("\n"), 1100);
      const extra = nearby ? "" : (lines.slice(Math.max(0, line - 4), line).join("\n").slice(-250) +
        "\n" + excerptEnd(lines.slice(line, line + 10).join("\n"), 450)).trim();
      const primary = (before + "\n" + after).trim();
      passages.push({
        heading: "Document: " + file.title + "\nPublisher: " + file.publisher + "\nCollection: " + manifest.name,
        source: { ...referenceInfo(file), provider: "soma", library: "soma:" + id, url: file.url,
          title: file.title + " — " + file.publisher + " · " + manifest.name },
        excerpt: extra && !primary.includes(extra) ? primary + "\n...\n" + extra : primary,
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

module.exports = { collectionSummary, listCollections, searchCollections, lookupDocuments, openPdf, readerSource, collectionHealth };
