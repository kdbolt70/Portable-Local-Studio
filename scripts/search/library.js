const { decodeHtml } = require("./content");
const { listCollections, searchCollections } = require("./collections");

// Kiwix is a separate, local-only source. Never pass its links to the web fetcher.
const origin = "http://127.0.0.1:15421";

async function readLocal(path, limit = 2_000_000) {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error("Invalid library URL.");
  let response;
  try {
    response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error("Offline library unavailable. Start Kiwix and try again.");
  }
  if (!response.ok) throw new Error("Library request failed (HTTP " + response.status + "). Refresh the library.");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Library response too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function text(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

// Extract the fields used from Kiwix OPDS entries and RSS items.
async function listLibraries() {
  const feed = await readLocal("/catalog/v2/entries?count=500");
  const books = [];
  for (const [entry] of feed.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi)) {
    // The content link identifies the installed edition. The OPDS name can omit its date.
    const id = entry.match(/href="\/content\/([^"/?#\\]+)"/)?.[1];
    const title = text(entry.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] || "");
    if (id && title && !/[\s%]/.test(id) && id !== "." && id !== "..") {
      books.push({ id, title, searchable: entry.includes("_ftindex:yes"),
        isQA: entry.includes("_category:stack_exchange") });
    }
  }
  return books;
}

const filler = new Set("a an the what which who when why where how is are was were do does did of to for in at by it and or can could would should i me my you your from about with that this on as tell explain describe use using".split(" "));

function termsOf(query) {
  const words = query.toLowerCase()
    // Trailing citation requests otherwise dominate the keyword retry.
    .replace(/[.?!]\s+(?:please\s+)?cite\b[^.?!]*[.?!]?\s*$/, " ")
    .replace(/^(?:what|which) (?:titles|articles|documents|sources) (?:discuss|mention|cover)\b|\bin the (?:offline )?library\b/g, " ")
    .replace(/\b(?:in|using) (?:one|two|three|a|\d+) (?:short )?(?:sentences?|paragraphs?|words?|bullet points?)\b/g, " ")
    .match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter(word => !filler.has(word)))].slice(0, 10);
}

async function candidates(books, terms) {
  const params = new URLSearchParams({ format: "xml", pageLength: "24", pattern: terms.join(" ") });
  // Kiwix expects a repeated parameter. Omitting it would search every archive.
  for (const book of books) params.append("books.name", book.id);
  const rss = await readLocal("/search?" + params);
  const hits = [];
  for (const [item] of rss.matchAll(/<item\b[^>]*>[\s\S]*?<\/item>/gi)) {
    const title = text(item.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
    const path = decodeHtml(item.match(/<link>([^<]+)<\/link>/)?.[1] || "");
    const book = books.find(b => path.startsWith("/content/" + b.id + "/"));
    if (!book || !title || /^(Category|File|Template|Help|Wikipedia|Portal):/i.test(title)) continue;
    if (book.isQA && !/\/questions\/\d+\//.test(path)) continue;
    if (/[\\?#\x00-\x1f]/.test(path) || new URL(path, origin).pathname !== path) continue;
    if (!hits.some(hit => hit.path === path)) hits.push({ title, path, book });
  }
  // Boost titles matching several query words, keeping Kiwix order for ties.
  const score = hit => terms.filter(term => hit.title.toLowerCase().includes(term)).length;
  return hits.sort((a, b) => score(b) - score(a));
}

function passage(html, terms, isQA) {
  // MediaWiki footnote numbers can be mistaken for Pepper's passage numbers.
  // Keep ordinary superscripts such as units and exponents in the evidence.
  const clean = html.replace(/<(script|style|noscript|nav|footer|table)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<sup\b[^>]*\bclass=["'][^"']*\b(?:mw-ref|reference)\b[^"']*["'][^>]*>[\s\S]*?<\/sup>/gi, "");
  // Stack Exchange puts the question before the answers. Prefer answer text.
  const start = isQA ? clean.search(/<div\b[^>]*\bdata-answerid=/i) : 0;
  if (start < 0) return "";
  const paragraphs = [...clean.slice(start).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(m => text(m[1])).filter(p => p.length >= 45);
  const score = p => terms.reduce((n, word) => n + Number(p.toLowerCase().includes(word)), 0);
  return paragraphs.sort((a, b) => score(b) - score(a)).slice(0, 2).join("\n").slice(0, 850);
}

async function searchWebsites(query, ids) {
  const terms = termsOf(query.split("[Attached File:")[0].slice(0, 500));
  if (!terms.length) throw new Error("Enter a topic to search in the selected libraries.");
  const catalog = await listLibraries();
  // A drive or archive may have changed since the picker opened. Reject stale selections as a unit.
  const books = [...new Set(ids)].map(id => catalog.find(book => book.id === id && book.searchable));
  if (books.some(book => !book)) throw new Error("A selected library is unavailable. Refresh the library selection.");
  let hits = await candidates(books, terms);
  if (!hits.length && terms.length > 2) {
    // Retry the two longest words when the full set is too restrictive.
    hits = await candidates(books, [...terms].sort((a, b) => b.length - a.length).slice(0, 2));
  }
  // Keep search order even if pages finish out of order. Skip unreadable hits before numbering citations.
  const results = await Promise.allSettled(hits.slice(0, 5).map(async hit => ({
    ...hit, excerpt: passage(await readLocal(hit.path, 8_000_000), terms, hit.book.isQA),
  })));
  const pages = results.filter(r => r.status === "fulfilled" && r.value.excerpt).slice(0, 2).map(r => r.value);
  if (!pages.length) {
    if (results.length && results.every(r => r.status === "rejected")) throw results[0].reason;
    return [];
  }
  return pages.map(({ book, path, title, excerpt }) => ({
    source: { title: title + " — " + book.title, url: origin + path, provider: "kiwix", library: book.id },
    excerpt,
  }));
}

async function libraryCatalog() {
  const [sites, docs] = await Promise.allSettled([listLibraries(), listCollections()]);
  const warnings = [];
  const libraries = [];
  if (docs.status === "fulfilled") {
    libraries.push(...docs.value.libraries);
    warnings.push(...docs.value.warnings);
  } else warnings.push(docs.reason.message);
  if (sites.status === "fulfilled") libraries.push(...sites.value);
  else warnings.push(sites.reason.message);
  return { libraries, warnings };
}

async function searchLibrary(query, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new Error("Select at least one library.");
  if (ids.some(id => typeof id !== "string")) throw new Error("Invalid library selection.");
  const unique = [...new Set(ids)];
  const projects = unique.filter(id => id.startsWith("soma:")).map(id => id.slice(5));
  const sites = unique.filter(id => !id.startsWith("soma:"));
  const question = query.split("[Attached File:")[0].trim().slice(0, 500);
  if (!question) throw new Error("Enter a topic to search.");
  const [documents, websites] = await Promise.all([
    projects.length ? searchCollections(question, projects) : [],
    sites.length ? searchWebsites(question, sites) : [],
  ]);
  const passages = [...documents, ...websites];
  if (!passages.length) throw new Error("No usable passages found in the selected libraries. Try fewer keywords or another collection.");
  const sources = passages.map(({ source }, i) => ({ ...source, index: i + 1 }));
  const context = passages.map(({ heading, excerpt }, i) =>
    "[" + (i + 1) + "] " + (heading || sources[i].title) + "\n" + excerpt).join("\n\n");
  return { sources, context };
}

module.exports = { listLibraries, libraryCatalog, searchLibrary };
