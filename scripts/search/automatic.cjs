// Rank installed metadata before opening any articles or querying a project.
// Aliases supplement sparse catalog descriptions. New books also work without them.
const aliases = {
  gardening: "grow growing soil vegetables potatoes plants plant seeds compost pruning",
  mechanics: "car vehicle engine automotive tires brakes",
  ifixit: "repair replace battery laptop phone screen",
  medlineplus: "medicine medication symptoms treatment dosage health",
  mdwiki: "medical disease diagnosis symptoms treatment",
  outdoors: "camping hiking backpacking trail wilderness",
  diy: "plumbing carpentry renovation wiring",
  ready: "disaster earthquake hurricane preparedness emergency evacuation",
  ham: "radio antenna",
};
const noise = new Set(("please give provide write show us little bit something could would should " +
  "summary overview brief short introduction quick help need much many long last get make " +
  "during after before through without into out up down more than then have has had will " +
  "our their they its there some any does also most first good best really want know find " +
  "happen happened happens like").split(" "));

function words(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter(w => !noise.has(w)).map(w => w.length > 4 ? w.replace(/(?<!s)s$/, "") : w))];
}

function skipSearch(question) {
  return /^(?:hi|hey|hello|thanks|thank you|good (?:morning|evening))[\s!.]*$/i.test(question) ||
    /^(?:(?:please|can you|could you|help me|please help me) )*(?:write|rewrite|draft|compose|translate|rephrase|proofread|brainstorm|debug|format|edit)\b/i.test(question) ||
    /^(?:summarize|shorten|expand) (?:this|the following|my|that|your)\b/i.test(question) ||
    /^[\d\s+*/().=%-]+$/.test(question);
}

// A conservative fallback rule for common safety topics, not a risk classifier.
function needsEvidence(question) {
  return /\b(?:safe|safety|unsafe|poison\w*|toxic|dose|dosage|medication|symptoms?|treatment|medical|emergency|bleach|disinfect\w*|drinking water|boil water|carbon monoxide|generators?|mold|floodwater|electric shock|first aid|food poisoning|refrigerat\w*|power outage\w*)\b/i.test(question);
}

function shortlist(terms, collections, sites) {
  const rank = books => books.map(book => {
    const name = words(book.title);
    const alias = aliases[book.id.split(/[._]/)[0]] || "";
    const topics = words([alias, ...(book.topics || [])].join(" "));
    const detail = words([book.description, ...(book.questions || [])].join(" "));
    const score = terms.reduce((s, w) => s + (name.includes(w) ? 4 : topics.includes(w) ? 3 : detail.includes(w) ? 1 : 0), 0);
    return { book, score };
  }).filter(item => item.score >= 2).sort((a,b) => b.score - a.score).map(item => item.book);
  const docs = rank(collections.filter(b => b.provider === "soma" && b.type === "curated" && b.count > 0));
  const available = sites.filter(b => b.searchable && !/^(personal|soma):/.test(b.id));
  const wiki = b => /^wikipedia(?:_|$)/i.test(b.id) || /^Wikipedia\b/i.test(b.title);
  const general = available.filter(wiki).sort((a,b) =>
    Number(/^en(g)?\b/.test(b.language)) - Number(/^en(g)?\b/.test(a.language)) ||
    (b.articles || 0) - (a.articles || 0))[0];
  return [...docs.slice(0, 2), ...rank(available.filter(b => !wiki(b))).slice(0, 2), ...(general ? [general] : [])];
}

function selectPassages(terms, passages) {
  const scored = [];
  for (const p of passages) {
    const gardening = terms.includes("grow") && /^gardening\./.test(p.source.library);
    const tokenize = text => words(gardening ? text.replace(/\b(?:planting|plant|growing)\b/gi, "grow") : text);
    const title = tokenize(p.source.title.split(" — ")[0]);
    const body = new Set(tokenize(p.excerpt));
    const inText = terms.filter(w => body.has(w));
    const hits = terms.filter(w => body.has(w) || title.includes(w));
    // A matching collection name alone says nothing about this passage.
    if (!inText.length || hits.length < Math.min(terms.length, Math.max(2, Math.ceil(terms.length / 2)))) continue;
    const numbers = terms.filter(w => /^\d+$/.test(w));
    if (numbers.length === 1 && title.some(w => /^\d+$/.test(w)) && !title.includes(numbers[0])) continue;
    const inTitle = terms.filter(w => title.includes(w)).length;
    if (p.source.provider === "kiwix" && !inTitle && hits.length < terms.length) continue;
    const score = hits.length * 2 + inText.length + inTitle +
      (p.source.provider === "soma" ? 4 : 0);
    scored.push({ p, score, inTitle });
  }
  scored.sort((a,b) => b.score - a.score);
  const chosen = [];
  const hasCurated = scored.some(({ p }) => p.source.provider === "soma");
  let remaining = 4400;
  for (const { p, score, inTitle } of scored) {
    if (chosen.length === 4 || score < scored[0].score * 0.6) break;
    // Keep the best page per archive. Supplement curated results only with
    // pages whose title covers the full topic.
    if (p.source.provider === "kiwix" && ((hasCurated && inTitle < terms.length) ||
        chosen.some(other => other.source.library === p.source.library))) continue;
    if (p.excerpt.length > remaining || chosen.some(other => other.source.url === p.source.url ||
        other.excerpt.trim() === p.excerpt.trim())) continue;
    chosen.push(p);
    remaining -= p.excerpt.length;
  }
  return chosen;
}

module.exports = { words, skipSearch, needsEvidence, shortlist, selectPassages };
