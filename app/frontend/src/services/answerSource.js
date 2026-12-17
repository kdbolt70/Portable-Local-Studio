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
  const sources = message.webSources || [];
  const auto = message.generationStats?.autoSources;
  const local = sources.filter(s => ["soma","kiwix","personal"].includes(s.provider));
  if (local.length) {
    // Count each supplied reference once, ignoring invented citation IDs.
    // A citation indicates a reference, not verification of the claim.
    const valid = new Set(local.map(s => s.index));
    const references = [...expandCitations(String(message.content)).matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]));
    const cited = new Set(references.filter(index => valid.has(index)));
    const warning = references.some(index => !valid.has(index))
      ? "A citation does not match a supplied source. Check the original references."
      : /\b(?:pages?|pp?\.)\s*#?\s*\d+/i.test(message.content)
        ? "Page numbers are unverified. Check the original document."
        : !references.length && message.content && !String(message.content).trim().endsWith("?")
          ? "No passages were cited. Check the supplied sources before relying on this answer."
          : undefined;
    const count = message.generationStats?.selectionCount;
    const scope = count && (count + (message.libraryWarnings?.length ? " selected" : " searched"));
    return { warning, label: [auto ? "Library answer · Auto" : "Library answer", scope, local.length + " supplied", cited.size + " cited"].filter(Boolean).join(" · ") };
  }
  if (message.generationStats?.web || sources.length) return { label: sources.length ? "Web answer" : "Web requested · No web sources returned" };
  if (auto && auto.outcome !== "skipped") {
    const reason = auto.outcome === "unavailable" ? "Library search incomplete" : "No matching local references";
    return { label: (auto.withheld ? "Auto" : "General knowledge") + " · " + reason, retry: true };
  }
  if (message.generationStats?.library) return { label: "Library requested · No sources returned" };
  if (!message.generationStats?.general) return { label: "No sources recorded", retry: true };
  return { label: (message.generationStats.attachment ? "Chat with attachments" : "General knowledge") +
    " · No Library search", retry: true };
}

// Old transcripts store extracted document text inline with the question.
// Keep that text out of the retry preview and the new search query.
export function retryQuestion(message) {
  if (message?.role !== "user") return "";
  const text = Array.isArray(message.content) ? message.content.find(p => p.type === "text")?.text : message.content;
  return typeof text === "string" ? text.split("[Attached File:")[0].trim() : "";
}
