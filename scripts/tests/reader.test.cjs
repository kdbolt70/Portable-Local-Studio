const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = import("../../app/frontend/src/services/reader.js");
const search = import("../../app/frontend/src/services/pdfSearch.js");

test("PDF queries match literal text across runs and line breaks, with Unicode word boundaries",async()=>{
  const {pageText,findPattern}=await search;
  const {text,starts}=pageText([{str:"Fuse "},{str:"box",hasEOL:true},{str:"A.1 (2)"},{str:" fusebox éfuse"}]);
  assert.deepEqual(starts,[0,5,9,16]);
  assert.equal(text.match(findPattern("fuse box A.1 (2)",false,false)).length,1);
  assert.equal(text.match(findPattern("fuse",false,true)).length,1);
  assert.equal(text.match(findPattern("fuse",true,true)),null);
  assert.equal(text.match(findPattern("fuse",false,false)).length,3);
  assert.equal(findPattern("   "),null);
});

test("search distinguishes empty and failed pages and reuses successful extraction",async()=>{
  const {scanPages,findPattern}=await search;
  const pages=["", "Guide guide", null, "Guide"];
  let reads=0, result;
  const pdf={numPages:pages.length,getPage:async i=>{
    reads++;
    if (pages[i-1]===null) throw Error("broken");
    return {getTextContent:async()=>({items:[{str:pages[i-1]}]})};
  }};
  const cache=new Map();
  for (const exact of [false,true]) {
    await scanPages(pdf,findPattern("Guide",exact,true),cache,new AbortController().signal,next=>{result=next;});
    assert.equal(result.empty,1);
    assert.equal(result.unreadable,1);
    assert.equal(result.checked,4);
    assert.deepEqual(result.hits.map(h=>h.number),exact ? [2,4] : [2,2,4]);
    assert.equal(result.pages.get(4).matches[0].index,result.count-1);
  }
  assert.equal(reads,5);
});

test("closing search discards late extraction and stops the scan",async()=>{
  const {scanPages,findPattern}=await search;
  const c=new AbortController(),cache=new Map();
  let reads=0;
  const pdf={numPages:50,getPage:async()=>({getTextContent:async()=>{
    reads++;c.abort();return {items:[{str:"example"}]};
  }})};
  await scanPages(pdf,findPattern("example"),cache,c.signal,()=>assert.fail("late results"));
  assert.equal(cache.size,0);
  assert.equal(reads,1);
});

test("outline navigation resolves named or direct internal destinations within bounds",async()=>{
  const {outlinePage}=await search;
  const pdf={numPages:6,getDestination:async name=>name==="chapter" ? [{num:29}] : null,
    getPageIndex:async ref=>ref.num===29 ? 4 : -1};
  assert.equal(await outlinePage(pdf,"chapter"),5);
  assert.equal(await outlinePage(pdf,[0]),1);
  assert.equal(await outlinePage(pdf,[6]),null);
  assert.equal(await outlinePage(pdf,"missing"),null);
});

test("reader intercepts verified library routes only and preserves new-tab gestures",async()=>{
  const {readerFormat,openSource} = await helpers;
  const source = {provider:"soma",url:"/api/library/pdf/home-care/"+"b".repeat(64)+".pdf"};
  assert.equal(readerFormat(source),"pdf");
  for (const url of [source.url+"?download","https://example.com"+source.url,"/api/library/pdf/../test.pdf"]) {
    assert.equal(readerFormat({...source,url}),undefined);
  }
  assert.equal(readerFormat({...source,provider:"kiwix"}),undefined);
  for (const ctrlKey of [true,false]) {
    let prevented=false;
    openSource({ctrlKey,preventDefault(){prevented=true;}},source,(item,read)=>{
      assert.equal(item,source);
      assert.equal(read,!ctrlKey);
    });
    assert.equal(prevented,!ctrlKey);
  }
});

test("personal PDF and image types use the local original, other files retain download behavior",async()=>{
  const {readerFormat} = await helpers;
  const personal = type=>readerFormat({type,provider:"personal",url:"/api/library/personal/file/"+"a".repeat(36)});
  for (const ext of ["png","jpg","jpeg","webp"]) assert.match(personal(ext),/^image\//);
  assert.equal(personal("pdf"),"pdf");
  for (const ext of ["svg","html","tiff","docx"]) assert.equal(personal(ext),undefined);
});

test("page jumps work across mixed page sizes, rotation, resize and long manuals",async()=>{
  const {pageLayout,atOffset} = await helpers;
  const measured = new Map([[1,{width:600,height:800}],[284,{width:900,height:600}]]);
  const layout = pageLayout(1371,measured,636,832,0,"width");
  assert.equal(layout.pages[0].height,800);
  assert.equal(layout.pages[283].height,400);
  assert.equal(atOffset(layout.pages,layout.pages[283].top),283);
  assert.equal(atOffset(layout.pages,-1),0);
  assert.equal(atOffset(layout.pages,layout.height),1370);
  const rotated = pageLayout(1371,measured,436,832,90,"page");
  assert.equal(rotated.pages[0].width,400);
  assert.equal(rotated.pages[0].height,300);
  const zoomed = pageLayout(1,measured,436,832,180,2);
  assert.equal(zoomed.width,1232);
  assert.equal(zoomed.pages[0].height,1600);
});

test("high density rendering respects canvas memory and dimension limits",async()=>{
  const {rasterScale} = await helpers;
  assert.equal(rasterScale(600,800,2),2);
  for (const [w,h] of [[6000,8000],[30000,200],[200,30000]]) {
    const scale=rasterScale(w,h,3);
    assert.ok(w*h*scale*scale<=8000001);
    assert.ok(Math.max(w,h)*scale<=8192);
  }
});
