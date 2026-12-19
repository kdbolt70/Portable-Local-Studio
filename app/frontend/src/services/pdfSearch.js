// Offsets use the original UTF-16 strings from PDF.js, including split text runs.
export function pageText(items) {
  let text = "";
  const starts = [];
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return {text,starts};
}

export function findPattern(query, matchCase, whole) {
  const words = query.trim().split(/\s+/u);
  if (!words[0]) return null;
  const literal = words.map(word=>word.replace(/[.*+?^$()|[\]\\]/g,"\\$&")).join("\\s+");
  const part = "[\\p{L}\\p{N}\\p{M}_]";
  return new RegExp(whole ? "(?<!"+part+")"+literal+"(?!"+part+")" : literal, matchCase ? "gu" : "giu");
}

export async function readPageText(pdf,number,cache,signal) {
  if (!cache.has(number)) {
    const page = await pdf.getPage(number);
    signal.throwIfAborted();
    const content = await page.getTextContent();
    signal.throwIfAborted();
    cache.set(number,pageText(content.items));
  }
  return cache.get(number);
}

export async function scanPages(pdf, pattern, cache, signal, publish) {
  const hits = [], pages = new Map();
  let unreadable = 0, empty = 0, last = 0;
  for (let number=1;number<=pdf.numPages && !signal.aborted;number++) {
    let page;
    try { page = await readPageText(pdf,number,cache,signal); }
    catch { unreadable++; }
    if (page) {
      if (!page.text.trim()) empty++;
      const matches = [];
      for (const match of page.text.matchAll(pattern)) {
        const hit = {number,index:hits.length,from:match.index,to:match.index+match[0].length};
        matches.push(hit);
        hits.push(hit);
      }
      if (matches.length) pages.set(number,{...page,matches});
    }
    if (signal.aborted) return;
    const now = performance.now();
    if (number===pdf.numPages || (hits.length && !last) || now-last>=120) {
      // The backing arrays are append-only. Limit every view to this published count.
      publish({hits,pages,count:hits.length,checked:number,empty,unreadable});
      last=now;
    }
    if (number%16===0) await new Promise(resolve=>setTimeout(resolve,0));
  }
}

// Only text nodes in the visible PDF.js layer are decorated. Never parse document text as HTML.
export function highlightPage(layer, page, active) {
  if (!page) return;
  let i=0, selected;
  const changed=[];
  for (let j=0;j<layer.textDivs.length;j++) {
    const div=layer.textDivs[j], text=layer.textContentItemsStr[j], start=page.starts[j];
    if (!text || start===undefined) continue;
    while (page.matches[i]?.to<=start) i++;
    if (!page.matches[i] || page.matches[i].from>=start+text.length) continue;
    let offset=0;
    const nodes=[];
    for (let k=i;k<page.matches.length && page.matches[k].from<start+text.length;k++) {
      const hit=page.matches[k];
      const from=Math.max(0,hit.from-start), to=Math.min(text.length,hit.to-start);
      const mark=document.createElement("mark");
      if (hit.index===active) {
        mark.className="reader-current";
        selected ??= mark;
      }
      mark.textContent=text.slice(from,to);
      nodes.push(text.slice(offset,from),mark);
      offset=to;
    }
    div.replaceChildren(...nodes,text.slice(offset));
    changed.push([div,text]);
  }
  return {selected,clear:()=>{for (const [div,text] of changed) div.textContent=text;}};
}

export async function outlinePage(pdf,dest) {
  const target=typeof dest==="string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(target) || target[0]==null) return null;
  const index=typeof target[0]==="number" ? target[0] : await pdf.getPageIndex(target[0]);
  return Number.isInteger(index) && index>=0 && index<pdf.numPages ? index+1 : null;
}
