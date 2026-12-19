import {readPageText} from "./pdfSearch.js";

export function canAskPdf(source) {
  if (source.type!=="pdf" || source.viewOnly) return false;
  if (source.provider==="personal") return source.document ?
    source.document.status==="ai" && source.document.policy==="ai" : source.aiAllowed===true;
  return source.provider==="soma" && (source.viewOnly===false || source.aiAllowed===true);
}

const ignore = new Set("the a an and for from in to of on about is are was be it this that those these what does do did where when who can should how much i my you me please tell pdf document page book manual guide say says explain summarize summary overview".split(" "));
const words = text => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).filter(w=>!ignore.has(w));

// Rank windows within this file only. Keep page numbers physical so that
// citations and the reader's page control always agree.
export async function collectPages({pdf,cache,page,question,previous,signal,progress}) {
  const terms = new Set(words(question));
  const followUp=previous && (!terms.size || /\b(it|its|that|those|them|this|these|they|there)\b|^(and |what about |how about |continue\b|what next\b|tell me more\b)/i.test(question));
  const prior = new Set(words(followUp ? previous.question : ""));
  const overview = !terms.size && !prior.size;
  const candidates = [], counts = new Map();
  let skipped = 0, fullPage;
  for (let n=page||1;n<=(page||pdf.numPages);n++) {
    signal.throwIfAborted();
    let text;
    try { text=(await readPageText(pdf,n,cache,signal)).text.trim(); }
    catch { signal.throwIfAborted(); }
    if (!text) skipped++;
    else {
      if (page) fullPage={page,text};
      for (let start=0;start<text.length;start+=1200) {
        const part = text.slice(start,start+1600);
        const hits = new Set(words(part).filter(w=>terms.has(w) || prior.has(w)));
        for (const w of hits) counts.set(w,(counts.get(w)||0)+1);
        candidates.push({page:n,text:part,hits});
        if (start+1600>=text.length) break;
      }
    }
    if (!page && n%16===0) {
      progress("Checking page "+n+" of "+pdf.numPages+"…");
      await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  if (!candidates.length) throw Error("No readable text here. Try another page or a PDF with selectable text.");
  for (const item of candidates) {
    item.score=0;
    for (const w of item.hits) item.score+=(terms.has(w)?1:0.35)*Math.log(1+candidates.length/counts.get(w));
    if (followUp && previous.sources.some(s=>s.page===item.page)) item.score+=0.15;
  }
  const ranked = page || overview ? candidates : candidates.filter(c=>c.score>0);
  if (!ranked.length) throw Error("No matching text in this PDF. Try words from the document or choose Current page.");
  ranked.sort((a,b)=>b.score-a.score);
  return {ranked,overview,skipped,total:candidates.length,fullPage};
}

export function selectPages({ranked,overview,skipped,total,fullPage},budget) {
  if (budget<400) throw Error("Shorten the question or load a model with more context.");
  if (fullPage && fullPage.text.length<=budget) return {passages:[fullPage],note:""};
  const count = Math.min(8,ranked.length,Math.max(1,Math.floor(budget/1200)));
  const passages=[];
  let partial=false;
  for (let i=0;i<count;i++) {
    const item=ranked[overview ? Math.floor(i*ranked.length/count) : i];
    const size=Math.floor(budget/(count-i));
    const first=item.hits.values().next().value;
    const hit=first ? item.text.toLowerCase().indexOf(first) : 0;
    const offset=Math.max(0,Math.min(item.text.length-size,hit-Math.floor(size/3)));
    const text=item.text.slice(offset,offset+size).trim();
    if (!text) continue;
    partial ||= text.length<item.text.trim().length;
    passages.push({page:item.page,text});
    budget-=text.length;
  }
  const note=[(partial || passages.length<total) && "Selected excerpts only.",
    skipped>0 && (skipped+(skipped===1?" page":" pages")+" without readable text.")].filter(Boolean).join(" ");
  return {passages,note};
}
