const test=require("node:test");
const assert=require("node:assert/strict");
const {readerEvidence}=require("../search/library");
const helpers=import("../../app/frontend/src/services/readerChat.js");

function fixture() {
  const calls=[], contents=["General information","Spare tire pressure 60 psi","Tire size",""];
  const pdf={numPages:contents.length,async getPage(n){
    calls.push(n);
    return {async getTextContent(){return {items:[{str:contents[n-1]}]};}};
  }};
  return {calls,pdf,question:"spare tire",cache:new Map(),signal:new AbortController().signal};
}

test("PDF chat reuses Find text, ranks passages, reports gaps and isolates the requested page",async()=>{
  const {collectPages,selectPages}=await helpers;
  const data=fixture();
  data.cache.set(1,{text:"General information"});
  const result=selectPages(await collectPages(data),2000);
  assert.deepEqual(data.calls,[2,3,4]);
  assert.equal(result.passages[0].page,2);
  assert.match(result.note,/1 page without/);
  const page=selectPages(await collectPages({...data,page:3}),2500);
  assert.deepEqual(page.passages,[{page:3,text:"Tire size"}]);
  assert.deepEqual(data.calls,[2,3,4]);
  await assert.rejects(collectPages({...data,page:4}),/readable/);
  await assert.rejects(collectPages({...data,question:"pumpkin"}),/matching/);
  assert.throws(()=>selectPages({},-1),/context/);
});

test("page mode sends a full page in reading order when it fits and excludes other pages",async()=>{
  const {collectPages,selectPages}=await helpers;
  const data=fixture();
  const text="Chapter ".repeat(350)+"spare tire pressure";
  data.cache.set(2,{text});
  const pages=await collectPages({...data,page:2});
  assert.deepEqual(selectPages(pages,3500),{passages:[{page:2,text}],note:""});
  assert.deepEqual(data.calls,[]);
  assert.match(selectPages(pages,600).passages[0].text,/pressure/);
});

test("aborted PDF jobs do not read further pages",async()=>{
  const {collectPages}=await helpers;
  const data=fixture();
  await assert.rejects(collectPages({...data,signal:AbortSignal.abort()}),{name:"AbortError"});
  assert.deepEqual(data.calls,[]);
});

test("personal AI permission is required in reader and checked again against current catalog",async()=>{
  const {canAskPdf}=await helpers;
  const url="/api/library/personal/file/example";
  const file={title:"Manual",ext:"pdf",status:"ai",policy:"ai",url};
  const catalog=async()=>({libraries:[{id:"personal:all",provider:"personal",searchable:true,files:[file]}]});
  const request={url,passages:[{page:1,text:"Terms"}]};
  const eligible=()=>canAskPdf({type:"pdf",provider:"personal",document:file});
  assert.ok(eligible());
  assert.equal((await readerEvidence(request,catalog)).sources[0].url,url+"#page=1");
  for (const [status,policy] of [["ai","search"],["stored","stored"],["queued","ai"],["ready","search"]]) {
    Object.assign(file,{status,policy});
    assert.ok(!eligible());
    await assert.rejects(readerEvidence(request,catalog),/unavailable/);
  }
});

test("curated evidence uses catalog identity and historical flags and rejects bad pages",async()=>{
  const url="/api/library/pdf/example";
  const file={title:"Original",role:"documents",pages:4,referenceStatus:"archived",url};
  const lookup=async()=>({...file,provider:"soma",library:"soma:example"});
  const request={url,passages:[{page:2,text:"Excerpt",url:"untrusted"}]};
  const {sources,context}=await readerEvidence(request,undefined,lookup);
  assert.equal(sources[0].url,url+"#page=2");
  assert.match(context,/historical use only/);
  for (const page of [0,2.5,5]) await assert.rejects(readerEvidence({url,passages:[{page,text:"x"}]},undefined,lookup),/Invalid/);
});
