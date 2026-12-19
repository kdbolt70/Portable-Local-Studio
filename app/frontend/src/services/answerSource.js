import { referenceLabel } from "./library.js";

// Some local models group references. Give each number its own link and
// let the caller check it against the references for this particular reply.
export function expandCitations(text) {
  return text.replace(/\[(\d+(?:\s*,\s*\d+)+)\](?!\()/g,
    (_, group) => group.split(/\s*,\s*/).map(n => "[" + n + "]").join(""));
}

// Read the completed turn's metadata. The picker may have changed since
// this reply, and older chats don't record whether a search was attempted.
export function answerSource(message) {
  if (message.role !== "assistant" || message.error ||
      (message.generationStats && message.generationStats.status !== "complete")) return null;
  const stats = message.generationStats || {};
  const sources = Array.isArray(message.webSources) ? message.webSources : [];
  const auto = stats.autoSources;
  const local = sources.filter(s => ["soma", "kiwix", "personal"].includes(s.provider));
  const notes = [...new Set(Array.isArray(message.libraryWarnings) ? message.libraryWarnings : [])];
  const reason = auto?.outcome === "unavailable" ? "Library search incomplete" : "No matching local references";
  if (auto?.withheld) return { kind: "withheld", label: "Unable to verify",
    detail: auto.outcome === "unavailable" ? reason : "Insufficient local evidence", retry: true };

  if (local.length) {
    // Ignore code samples and Markdown links. A reference number only tells
    // us which source the model cited, never whether it supports the claim.
    const prose = String(message.content || "").replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\[\d+(?:\s*,\s*\d+)*\]\([^)]*\)/g, " ");
    const valid = new Set(local.map(s => s.index));
    const references = [...expandCitations(prose).matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]));
    const cited = new Set(references.filter(index => valid.has(index)));
    const invalid = [...new Set(references.filter(index => !valid.has(index)))];
    if (invalid.length) notes.push("No supplied source matches " + invalid.map(n => "[" + n + "]").join(", ") + ".");
    if (/\b(?:pages?|pp?\.)\s*#?\s*\d+/i.test(prose)) notes.push("Check page numbers in the original document.");
    // A cited passage can still be an explicit admission of missing information.
    const missing = /\b(?:sources?|passages?|documents?|provided (?:text|material|information))\s+(?:do(?:es)? not|do(?:es)?n['\u2019]t)\s+(?:say|specify|provide|mention|contain|include|state|identify|indicate)\b/i.test(prose);
    if (/\b(?:sources|passages|references|documents)\s+(?:disagree|conflict|contradict each other)\b/i.test(prose))
      notes.push("The reply reports conflicting information. Compare the original sources before acting.");
    if (missing) notes.push("The reply reports missing information. Try another source.");
    else if (!references.length && !prose.trim().endsWith("?")) notes.push("The reply cites no passages. Check the sources below.");
    for (const source of local) {
      const status = referenceLabel(source);
      if (!status) continue;
      const alternative = source.officialIndex && local.find(s => s.index === source.officialIndex && !referenceLabel(s));
      notes.push("[" + source.index + "] " + status + " \u00b7 " + source.title +
        (alternative ? ". See the official guide in [" + alternative.index + "]." : ". Check for updated guidance before acting."));
    }
    const limited = !!notes.length || !cited.size;
    const count = stats.selectionCount;
    const scope = count && (count + (message.libraryWarnings?.length ? " selected" : " searched"));
    return {
      kind: limited ? "limited" : "cited",
      label: limited ? "Limited evidence" : "Library sources cited",
      detail: [auto && "Auto", scope, local.length + " supplied", cited.size + " cited"].filter(Boolean).join(" \u00b7 "),
      notes, retry: limited,
    };
  }
  if (stats.web || sources.length) return sources.length
    ? { kind: "web", label: "Web sources supplied" }
    : { kind: "limited", label: "Limited evidence", detail: "No web sources returned", retry: true };
  if (auto && ["miss", "unavailable"].includes(auto.outcome)) {
    return { kind: "general", label: "General knowledge", detail: reason, retry: true };
  }
  if (stats.library || auto?.outcome === "matched") return { kind: "limited", label: "Limited evidence", detail: "No Library sources returned", notes, retry: true };
  if (!stats.general) return { kind: "unknown", label: "No sources recorded", retry: true };
  return { kind: stats.attachment ? "attachment" : "general",
    label: stats.attachment ? "Chat with attachments" : "General knowledge", detail: "No Library search", retry: true };
}

// Old transcripts store extracted document text inline with the question.
// Keep that text out of the retry preview and the new search query.
export function retryQuestion(message) {
  if (message?.role !== "user") return "";
  const text = Array.isArray(message.content) ? message.content.find(p => p.type === "text")?.text : message.content;
  return typeof text === "string" ? text.split("[Attached File:")[0].trim() : "";
}
