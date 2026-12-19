// Rank installed metadata before opening any articles or querying a project.
// Aliases supplement sparse catalog descriptions. New books also work without them.
const {sourceTopics}=require("./source-topics.cjs");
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
    /^(?:calculate\s+)?\d+(?:\.\d+)?(?:\s+(?:plus|minus|times|divided by)\s+\d+(?:\.\d+)?)+[.?]?$/i.test(question) ||
    /^[\d\s+*/().=%-]+$/.test(question);
}

// A conservative fallback rule for common safety topics, not a risk classifier.
function needsEvidence(question) {
  return hazards.some(pattern => pattern.test(question));
}

const hazards = [
  /\b(?:safe(?:ly|ty|st|r)?|unsafe|poison\w*|toxic|dos(?:e|age)s?|medications?|symptoms?|treat(?:ment|ed)?|medical|first aid|disease\w*|diagnos\w*)\b/i,
  /\b(?:strokes?|burns?|fractures?|sprains?|allerg\w*|stings?|hypothermia|heat exhaustion|dehydration|frostbite|avian influenza|bird flu)\b/i,
  /\b(?:emergenc(?:y|ies)|disasters?|earthquakes?|hurricanes?|tsunamis?|tornado\w*|fires?|flood\w*|mold|mildew|lightning|blackouts?|power outages?)\b/i,
  /\b(?:carbon monoxide|generators?|gensets?|electric(?:al)? (?:shock|outlets?|hazards?)|circuit breakers?|brakes?|overheat\w*|dryer.{0,25}hot)\b/i,
  /\b(?:bleach|disinfect\w*|contaminat\w*|drinking water|boil water|refreez\w*|raw (?:chicken|meat)|refrigerat\w*|fridge)\b/i,
];

// Keep discovery normalization separate from the terms sent to search providers.
const broad = new Set("home system general guide reference service information material basic small large use using work way care help type common different simple prepare preparing household".split(" "));
function stem(w) {
  if (w.length < 5 || !/^[a-z]+$/.test(w)) return w;
  if (w.endsWith("ie")) return w.slice(0,-2)+"y"; // words() already removed plural s
  return w.replace(/^(.{3,}?)(ing|ed)$/, (_,base) => base.replace(/([bdgmnprt])\1$/, "$1"))
    .replace(/e$/, "");
}
const byId = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function rankSources(terms, books) {
  const query = terms.map(stem);
  const phrase = " "+query.join(" ")+" ";
  const frequency = new Map();
  const candidates = books.map(book => {
    const hits = new Map();
    let bonus = 0;
    function match(text, weight) {
      const tokens = words(text).filter(w => !/^(a|an|the|and|of|for|to|in|on)$/.test(w));
      const keys = tokens.map(stem);
      if (keys.length > 1 && phrase.includes(" "+keys.join(" ")+" "))
        bonus = Math.max(bonus, weight * 2);
      keys.forEach((key,i) => {
        if (!query.includes(key)) return;
        if (weight === 4 && i && phrase.includes(" "+keys[i-1]+" "+key+" "))
          bonus = Math.max(bonus, 7);
        const token = tokens[i];
        const specific = /[a-z]/.test(token) && /\d/.test(token) ||
          (tokens.length === 1 && /^[a-z]{2,5}$/.test(token) && text === text.toUpperCase());
        let points = weight === 3 && keys.length > 1 ? 2 : weight;
        if (specific) points += 4;
        if (broad.has(token) || /^\d+$/.test(token)) points = 0.5;
        hits.set(key, Math.max(points, hits.get(key) || 0));
      });
    }
    match(book.title,4);
    for (const topic of [...sourceTopics(book), ...(book.topics || [])]) match(topic,3);
    match([book.description, ...(book.questions || [])].join(" "),1);
    for (const key of hits.keys()) frequency.set(key,(frequency.get(key)||0)+1);
    return {book,hits,bonus};
  });
  for (const candidate of candidates) {
    let score = candidate.bonus;
    for (const [key,points] of candidate.hits)
      score += points / Math.sqrt(1 + (frequency.get(key)-1)/5);
    candidate.score = score;
  }
  return candidates.filter(c => c.score >= 1.8 || [...c.hits.values()].some(v => v >= 3))
    .sort((a,b) => b.score - a.score || byId(a.book,b.book)).map(c => c.book);
}

function shortlist(terms, collections, sites) {
  const rank = books => rankSources(terms, books);
  const docs = rank(collections.filter(b => b.provider === "soma" && b.type === "curated" && b.count > 0));
  const available = sites.filter(b => b.searchable && !/^(personal|soma):/.test(b.id));
  const wiki = b => /^wikipedia(?:_|$)/i.test(b.id) || /^Wikipedia\b/i.test(b.title);
  const general = available.filter(wiki).sort((a,b) =>
    Number(/^en(g)?\b/.test(b.language)) - Number(/^en(g)?\b/.test(a.language)) ||
    (b.articles || 0) - (a.articles || 0) || byId(a,b))[0];
  return [...docs.slice(0, 2), ...rank(available.filter(b => !wiki(b))).slice(0, 2), ...(general ? [general] : [])];
}

// Only expand equivalents for matching retrieved text. Discovery hints and
// collection names cannot establish evidence.
const equivalents = new Map([
  ["genset","generator"], ["fridge","refrigerator"], ["blackout","outage"],
  ["orientation","orient"], ["hot","overheat"], ["overheated","overheat"],
  ["overheating","overheat"], ["mildew","mold"]
]);
const modifiers = new Set("difference between getting work goes why reliable been we".split(" "));
function evidenceTerm(word) {
  return stem(equivalents.get(word) || word);
}

function selectPassages(terms, passages, question = "") {
  const cautious = needsEvidence(question);
  const recognition = cautious && /\b(?:recognize|spot|symptoms?|signs?)\b/i.test(question);
  const comparison = /\b(?:difference between|compare|versus|vs)\b/i.test(question);
  const dosing = cautious && /\bdos(?:e|age)s?\b/i.test(question);
  const action = cautious && /\b(?:what (?:should|can|do) (?:i|we) do|first aid for|how (?:to|(?:do|should|can) (?:i|we)) treat)\b/i.test(question);
  const quantity = cautious && /\bhow (?:much|many|long|often)\b/i.test(question);
  const focus = terms.filter(t => !modifiers.has(t) &&
    !(recognition && /^(recognize|spot|symptom|sign)$/.test(t)) &&
    !(comparison && /^(compare|versus|vs)$/.test(t)));
  if (focus.length) terms = focus;
  if (/\bgo[- ]bag\b/i.test(question)) terms = [...terms.filter(t=>t!=="go"),"emergency"];
  const keys = [...new Set(terms.map(evidenceTerm))];
  if (!keys.length) return [];
  const numbers = terms.filter(w => /^\d+$/.test(w));
  const identifiers = terms.filter(w => /\d/.test(w) && /[a-z]/.test(w));
  const scored = [];
  for (const p of passages) {
    if (cautious && p.source.referenceStatus) continue;
    const gardening = terms.includes("grow") && /^gardening\./.test(p.source.library);
    const tokenize = text => words(gardening ? text.replace(/\b(?:planting|plant|growing)\b/gi, "grow") : text).map(evidenceTerm);
    const title = tokenize(p.source.title.split(" — ")[0]);
    const body = new Set(tokenize(p.excerpt));
    const inText = keys.filter(w => body.has(w));
    const hits = keys.filter(w => body.has(w) || title.includes(w));
    // A matching collection name alone says nothing about this passage.
    if (!inText.length || hits.length < Math.min(keys.length, Math.max(2, Math.ceil(keys.length / 2)))) continue;
    if (identifiers.some(id => !hits.includes(id))) continue;
    if (numbers.length === 1 && title.some(w => /^\d+$/.test(w)) && !title.includes(numbers[0])) continue;
    const inTitle = keys.filter(w => title.includes(w)).length;
    const full = hits.length === keys.length;
    const article = p.source.provider === "kiwix";
    if (article && !inTitle && (!full || keys.length < 2 || (cautious && !comparison))) continue;
    if (cautious) {
      if (inText.length < Math.min(2, keys.length) && !(full && inTitle)) continue;
      // Broad safety language alone cannot establish a subject or a dose.
      if (!inText.some(w => !/^(saf|safe|safety|safely|unsafe|risk|danger|hazard|emergency)$/.test(w))) continue;
      if (dosing && (!full || !/\d\s*(?:mg|mcg|ml|g|units?|tablets?)\b/i.test(p.excerpt))) continue;
      if (recognition && !/\b(?:symptoms?|signs?|indicat\w*|warn\w*)\b/i.test(p.excerpt)) continue;
      if (comparison && !full) continue;
      if (quantity && !/\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|half|a)\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|gallons?|liters?|cups?|ounces?|drops?|ml|mg|kg)\b/i.test(p.excerpt)) continue;
      // A container size and an unrelated shelf life are not a supply target.
      if (quantity && /\b(?:store|stockpile|stock up)\b/i.test(question) &&
          !/\b(?:per|each|every|for|a|one)\s+(?:person|household|family|day|week|month)\b|\b\d+[- ]days?['’ ]+supply\b/i.test(p.excerpt)) continue;
      if (action && !/\b(?:should|must|avoid|stay|protect|seek|take|move|keep|leave|call|stop|shelter|remove|apply|cover|rinse|wash|place|do not)\b/i.test(p.excerpt)) continue;
    }
    const strong = full || (inText.length >= 2 && inTitle > 0);
    const score = hits.length * 2 + inText.length + inTitle +
      (p.source.provider === "soma" ? 3 : 0) + (full ? 2 : 0);
    scored.push({ p, score, strong, full, inTitle });
  }
  const curated = scored.some(item => item.p.source.provider === "soma");
  const specialist = scored.some(({p,full}) => full && !/^wikipedia(?:_|$)/i.test(p.source.library));
  scored.sort((a,b) => b.score - a.score);
  const chosen = [];
  let remaining = 4400;
  for (const { p, score, strong, full, inTitle } of scored) {
    if (chosen.length === 4) break;
    if (score < scored[0].score * (strong ? 0.45 : 0.6)) continue;
    if (p.source.provider === "kiwix") {
      if ((specialist || curated) && /^wikipedia(?:_|$)/i.test(p.source.library)) {
        if (!full && inTitle < 2) continue;
        const media = /\b(?:video game|film|album|song|tv series|bonus disc|website)\b/i;
        if (media.test(p.source.title.split(" — ")[0]) && !media.test(question)) continue;
      }
      const same = chosen.filter(other => other.source.library === p.source.library).length;
      if (same >= 2 || (same && (!strong || keys.length === 1 || cautious))) continue;
      if (curated && (cautious ? inTitle !== keys.length : !full)) continue;
    }
    if (p.excerpt.length > remaining || chosen.some(other => other.source.url === p.source.url ||
        other.excerpt.trim() === p.excerpt.trim())) continue;
    chosen.push(p);
    remaining -= p.excerpt.length;
  }
  return chosen;
}

module.exports = { words, skipSearch, needsEvidence, shortlist, selectPassages };
