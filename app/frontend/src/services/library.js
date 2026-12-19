// Only explicit catalog provenance selects a category. Attachments aren't library imports.
export const categories = {
  all: "All content", personal: "My documents", curated: "Knowledge collections", websites: "Offline websites",
};

export const categoryOf = book => book.provider === "personal" ? (book.type === "collection" ? "curated" : "personal") :
  book.provider === "soma" ? book.type : "websites";
export const statusLabel = { stored: "Stored only", queued: "Processing", ready: "Searchable",
  ai: "Available to AI", partial: "Searchable · AI incomplete", failed: "Processing failed" };
export const fileSize = bytes => bytes < 1024 ? bytes + " B" : bytes < 1048576 ?
  (bytes / 1024).toFixed(1) + " KB" : bytes < 1073741824 ?
    (bytes / 1048576).toFixed(1) + " MB" : (bytes / 1073741824).toFixed(1) + " GB";
export const plainQuery = query => query.replace(/^"(.+)"$/, "$1").trim();
export const count = (n, noun) => n.toLocaleString() + " " + noun + (n === 1 ? "" : "s");

export function featuredSources(books) {
  const rank = book => book.provider === "personal" ? 3 : book.featured === true ? 0 :
    categoryOf(book) === "curated" && book.description ? 1 : 2;
  const candidates = books.filter(book => book?.id && book.title?.trim() &&
    !/\.(zim|pdf)$/i.test(book.title.trim()) && book.available !== false &&
    (categoryOf(book) === "websites" || book.count > 0));
  candidates.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id));
  const cards = [];
  for (const book of candidates) {
    if (cards.some(item => item.id === book.id ||
      item.title.trim().toLowerCase() === book.title.trim().toLowerCase())) continue;
    cards.push(book);
    if (cards.length === 4) break;
  }
  return cards;
}

// Short labels for known manifests. Inventory alone determines which cards exist.
const topics = new Map([
  ["soma:power-outages", ["Blackouts and backup generators", "Help me plan for a power outage."]],
  ["soma:household-emergency-planning", ["Supply kits and family contact plans", "Help me make a family emergency plan."]],
  ["soma:emergency-food-safety", ["Groceries after outages and floods", "Help me organize my pantry."]],
  ["soma:emergency-water-hygiene", ["Water storage and hand hygiene", "How much water should I store?"]],
  ["soma:disaster-recovery", ["Returning home and cleaning up mold", "Help me make a home cleanup checklist."]],
]);

export function homeDetail(book) {
  return topics.get(book.id)?.[0] || book.description || (categoryOf(book) === "websites"
    ? siteDetails(book) || "Offline website" : count(book.count, "document"));
}

export function homePrompts(cards) {
  const example = cards.map(book => topics.get(book.id)?.[1]).find(Boolean);
  return [example || "Explain how solar panels work.", "Help me create a household inventory.",
    "Draft a weekly meal plan."];
}

export function siteDetails(book) {
  let language = book.language;
  if (language) {
    try { language = new Intl.DisplayNames(["en"], { type: "language" }).of(language); } catch { /* Keep supplied code. */ }
  }
  return [Number.isInteger(book.articles) && count(book.articles, "article"), language,
    book.issued && "Snapshot " + book.issued, !book.searchable && "Browse only"].filter(Boolean).join(" · ");
}

export function referenceLabel(source) {
  if (source?.provider !== "kiwix" && source?.provider !== "soma") return "";
  switch (source.referenceStatus) {
    case "archived": return "Archived";
    case "superseded": return "Superseded";
    case "outdated": return "Outdated";
    case "unchecked": return "Guide status unavailable";
    default: return "";
  }
}

export function referenceDate(source) {
  if (source?.provider === "kiwix" && source.snapshot) return "Snapshot " + source.snapshot;
  if (source?.provider === "soma" && source.editionOrMetadata) return "Source metadata: " + source.editionOrMetadata;
  return "";
}

export function librarySource(book, file, hit, query = "") {
  if (book.provider === "personal") {
    return { ...hit, id: file.url, url: file.url, title: file.title || file.filename, provider: "personal",
      matchedText: file.ext==="pdf" ? plainQuery(query) : undefined,
      type: file.ext, library: book.id, document: file,
      detail: [file.ext.toUpperCase(), fileSize(file.size), statusLabel[file.status],
        file.groups.length ? count(file.groups.length, "collection") : "Unorganized"].join(" · ") };
  }
  const pdf = book.provider === "soma";
  const url = file?.url || hit?.url || "http://127.0.0.1:15421/content/" + book.id + "/";
  const matchedText = (pdf || hit) && plainQuery(query);
  const location = matchedText ? url + (pdf ? "#search=" : "#:~:text=") + encodeURIComponent(matchedText) : url;
  const info = pdf ? { provider: "soma", referenceStatus: file.referenceStatus, editionOrMetadata: file.editionOrMetadata,
    viewOnly: file.role === "resources" || !book.searchable }
    : { provider: "kiwix", referenceStatus: hit?.referenceStatus, snapshot: book.issued };
  const detail = pdf ? ["PDF", file.pages && count(file.pages,"page"), file.publisher, referenceDate(info), book.title, file.filename,
    (file.role === "resources" || !book.searchable) && "View only"] :
    hit ? [book.title, referenceDate(info)] : [siteDetails(book)];
  return {
    id: url, ...info, type: pdf ? "pdf" : hit ? "article" : "website",
    library: book.id, title: file?.title || hit?.title || book.title, url, location,
    matchedText, articlePath: hit?.articlePath, passages: hit?.passages,
    excerpt: hit?.excerpt, detail: detail.filter(Boolean).join(" · "),
  };
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function ordered(items, order) {
  return items.sort((a, b) => {
    if (order === "relevance" && a.priority !== b.priority) return b.priority - a.priority;
    if (order === "relevance" && a.hit && b.hit) return a.rank - b.rank;
    return (order === "desc" ? -1 : 1) * byName.compare(a.title, b.title);
  });
}

function priority(values, needle) {
  const fields = values.filter(Boolean).map(value => value.toLowerCase());
  if (fields.includes(needle)) return 4;
  if (fields.some(value => value.includes(needle))) return 3;
  return 0;
}

// Keep the providers' result orders separate. Never mix raw scores.
export function searchRows(books, hits, query, order, scoped) {
  const needle = plainQuery(query).toLowerCase();
  const rows = new Map();
  const groups = [];
  const byId = new Map(books.map(book => [book.id, book]));
  const indexed = new Map(hits.map((item, rank) => [item.url, { item, rank }]));
  for (const book of books) {
    const match = priority([book.title], needle);
    if (!scoped && match && categoryOf(book) !== "personal") groups.push({ ...book, priority: match });
    for (const file of book.files || []) {
      const name = priority([file.title, file.filename], needle);
      const found = indexed.get(file.url);
      if (!name && !found) continue;
      const source = librarySource(book, file, found?.item, query);
      rows.set(source.id, { ...source, hit: !!found, rank: found?.rank,
        priority: name || (source.excerpt?.toLowerCase().includes(needle) ? 2 : 1) });
    }
  }
  for (const [rank, hit] of hits.entries()) {
    const book = byId.get(hit.library);
    if (!book || hit.provider !== "kiwix" || categoryOf(book) !== "websites") continue;
    const source = librarySource(book, null, hit, query);
    rows.set(source.id, { ...source, rank, hit: true, priority: priority([hit.title], needle) ||
      (hit.excerpt?.toLowerCase().includes(needle) ? 2 : 1) });
  }
  return { groups: ordered(groups, order), sources: ordered([...rows.values()], order) };
}

// Kiwix catalog entries need not carry a provider. The normalized result does.
export function askScopes(source,group) {
  if (!group?.searchable || source.viewOnly || (source.provider==="personal" &&
      (source.document?.status!=="ai" || source.document.policy!=="ai"))) return [];
  const scopes=[];
  const website=source.provider==="kiwix";
  if (website && source.type==="article" && source.articlePath) {
    scopes.push({kind:"article",label:"This article",detail:"Use only the selected article."});
  } else if (source.type==="pdf") {
    scopes.push({kind:"pdf",label:"This document",detail:"Use only this PDF."});
    const other=group.files?.some(file=>file.url!==source.url && (group.provider==="personal"
      ? file.status==="ai" && file.policy==="ai" : file.role==="documents"));
    if (!other) return scopes;
  }
  scopes.push(website
    ? {kind:"website",label:"All of "+group.title,detail:"Search across this offline website."}
    : {kind:"collection",label:group.type==="personal" ? "My documents" : "Entire collection",
       detail:"Search AI-enabled documents in “"+group.title+"”."});
  return scopes;
}

export function highlightTerms(query) {
  const value = plainQuery(query);
  if (!value) return null;
  const terms = query.startsWith('"') && query.endsWith('"') ? [value] : [value, ...(value.match(/[\p{L}\p{N}]+/gu) || []).slice(0, 20)];
  const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(" + [...new Set(terms)].map(escape).join("|") + ")", "giu");
}
