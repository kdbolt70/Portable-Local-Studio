const {test}=require("node:test");
const assert=require("node:assert/strict");
const {libraryChat}=require("../search/library");

const origin="http://127.0.0.1:15421";
const path="/content/wiki/Tahoe";
const lead="The selected article begins with an introduction to the vehicle.";
const detail="Production began in the relevant year, according to the article.";
const ask=(changes={})=>libraryChat([{role:"user",content:"When did production begin?"}],
  [],String,false,{reader:{kind:"article",library:"wiki",path,budget:1500,...changes}});

function fixture(t,body,type="text/html") {
  const calls=[];
  t.mock.method(global,"fetch",async(url,options)=>{
    assert.equal(url.origin,origin);
    assert.equal(options.redirect,"error");
    calls.push(url.pathname);
    if(url.pathname==="/catalog/v2/entries")return new Response(
      '<entry><title>Wiki</title><link href="/content/wiki"/><tags>_ftindex:yes</tags></entry>'+
      '<entry><title>Answers</title><link href="/content/qa"/><tags>_ftindex:yes;_category:stack_exchange</tags></entry>');
    return new Response(body,{headers:{"content-type":type}});
  });
  return calls;
}

test("article requests read the exact installed path and ignore supplied evidence",async t=>{
  const calls=fixture(t,'<title>Tahoe</title><main><p>'+lead+'</p><p>'+detail+
    '</p><script><p>Script text is excluded from the evidence for this article.</p></script></main>');
  const answer=await ask({passages:[{text:"fabricated"}]});
  assert.deepEqual(calls,["/catalog/v2/entries",path]);
  assert.equal(answer.webSources.length,1);
  assert.equal(answer.webSources[0].url,origin+path);
  assert.equal(answer.webSources[0].title,"Tahoe — Wiki");
  assert.match(answer.libraryContext,/Production began/);
  assert.doesNotMatch(answer.libraryContext,/fabricated|Script text/);
  assert.match(answer.messages.at(-1).content,/Only this offline article/);
});

test("uninstalled editions, mismatched paths, listings and navigation escapes never reach article fetch",async t=>{
  const calls=fixture(t,"");
  for(const item of [{path:"/content/other/Tahoe"},{path:"/content/wiki/../other/Tahoe"},
    {path:"/content/wiki/%2e%2e/other"},{path:"/content/wiki/Tahoe?x"},{path:"/content/wiki/"},
    {path:"/content/wiki/Category%3AListings"},{path:"/content/qa/questions/tagged/car",library:"qa"},
    {path:"/content/old/Tahoe",library:"old"}]) await assert.rejects(ask(item),/individual article/);
  assert.ok(calls.every(p=>p==="/catalog/v2/entries"));
});

test("an empty or image-only article never broadens retrieval",async t=>{
  const calls=fixture(t,"<title>Tahoe</title><main><img></main>");
  await assert.rejects(ask(),/No readable/);
  assert.deepEqual(calls,["/catalog/v2/entries",path]);
});

test("a binary resource cannot supply evidence",async t=>{
  fixture(t,"<title>Tahoe</title><p>"+lead+"</p>","application/pdf");
  await assert.rejects(ask(),/not a readable article/);
});

test("a historical guide keeps its warning and cannot bring in a replacement",async t=>{
  const calls=fixture(t,'<title>Guide</title><details data-guide-flag><summary>Archived Guide</summary></details><p>'+lead+'</p>');
  const answer=await ask();
  assert.equal(answer.webSources[0].referenceStatus,"archived");
  assert.match(answer.libraryContext,/historical use only/);
  assert.equal(calls.length,2);
});
