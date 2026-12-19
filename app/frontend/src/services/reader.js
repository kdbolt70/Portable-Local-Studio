// Only route known library endpoints through the viewer. External sites keep their links.
const personal = /^\/api\/library\/personal\/file\/[a-f0-9-]{36}$/;
const curated = /^\/api\/library\/pdf\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-f0-9]{64}\.pdf$/;
const formats = new Map([["pdf","pdf"],["png","image/png"],["jpg","image/jpeg"],
  ["jpeg","image/jpeg"],["webp","image/webp"]]);

export function readerFormat(source) {
  if (source.provider === "soma" && curated.test(source.url)) return "pdf";
  if (source.provider === "personal" && personal.test(source.url)) return formats.get(source.type);
}

export function openSource(event, source, onOpen) {
  const read = readerFormat(source) && !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey;
  if (read) event.preventDefault();
  onOpen(source, !!read);
}

export function pageLayout(count, measured, width, height, rotation, zoom) {
  let top = 16;
  let span = width;
  const pages = Array.from({length:count}, (_,index)=>{
    const size = measured.get(index+1) || measured.get(1);
    const [w,h] = rotation % 180 ? [size.height,size.width] : [size.width,size.height];
    const fit = Math.max(1,width-36)/w;
    const scale = zoom==="width" ? fit : zoom==="page" ? Math.min(fit,Math.max(1,height-32)/h) : zoom;
    const page = {number:index+1, top, width:w*scale, height:h*scale, scale};
    span = Math.max(span,page.width+32);
    top += page.height+16;
    return page;
  });
  return {pages, width:span, height:top};
}

// Locate by page top so a jump to page N stays on N even at very small zoom.
export function atOffset(pages, y) {
  let low=0, high=pages.length;
  while (high-low>1) {
    const mid = (low+high) >> 1;
    if (pages[mid].top<=y) low=mid;
    else high=mid;
  }
  return low;
}

export function rasterScale(width,height,density) {
  // Bound both the longest side and the pixel count for posters at high zoom.
  return Math.min(density, 8192/width, 8192/height, Math.sqrt(8_000_000/(width*height)));
}
