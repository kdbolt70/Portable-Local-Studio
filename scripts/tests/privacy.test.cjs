const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");

test("isolated Studio keeps raw evidence, images and reviewed queries out of disk history and logs", {timeout:30000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"studio-privacy-"));
  const studio = path.join(root,"Studio");
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child,"close");
      child.kill();
      await done;
    }
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  });
  await fs.mkdir(path.join(studio,"app/dist"),{recursive:true});
  await fs.mkdir(path.join(root,"Models"));
  for (const dir of ["server","search"]) {
    await fs.cp(path.join(__dirname,"..",dir),path.join(studio,"scripts",dir),{
      recursive:true,filter:async file=>(await fs.lstat(file)).isDirectory() || /\.(c?js|json)$/.test(file),
    });
  }
  // Let Windows choose the port and observe HTTP clients inside this child.
  await fs.writeFile(path.join(studio,"probe.cjs"),String.raw`
    const dc = require("node:diagnostics_channel");
    for (const event of ["undici:request:create","http.client.request.start"]) {
      dc.subscribe(event,()=>console.log("OUTBOUND_HTTP"));
    }
    const http = require("node:http");
    const create = http.createServer;
    http.createServer = (...args) => {
      const server = create(...args);
      server.once("listening",()=>process.send(server.address()));
      return server;
    };
    const probe = require("node:net").createServer();
    probe.listen(0,"127.0.0.1",()=>{
      process.env.PORT = String(probe.address().port);
      probe.close(()=>require("./scripts/server/serve.cjs"));
    });
  `);
  child = fork(path.join(studio,"probe.cjs"),[],{
    cwd:studio,silent:true,windowsHide:true,execArgv:[],
    env:{...process.env,PEPPER_ROOT:root,PEPPER_COLLECTION_HASHES:""},
  });
  const closed = once(child,"close");
  let log = "";
  for (const stream of [child.stdout,child.stderr]) stream.on("data",b=>{log+=b;});

  const [address] = await Promise.race([once(child,"message"),closed.then(()=>{throw Error(log);})]);
  assert.equal(address.address,"127.0.0.1");
  const base = "http://127.0.0.1:"+address.port;
  const origin = base;
  const request = async (url,data) => {
    const res = await fetch(base+"/api/"+url,{headers:{origin},redirect:"error",
      ...(data && {method:"POST",body:JSON.stringify(data)})});
    assert.equal(res.headers.get("cache-control"),"no-store");
    assert.equal(res.headers.get("referrer-policy"),"no-referrer");
    const result = await res.json();
    assert.equal(res.status,200,result.error);
    return result;
  };
  const {session} = await request("llm/conversations");
  const conversation = {id:"audit",title:"Synthetic",messages:[
    {role:"user",content:[{type:"text",text:"QUESTION_MARKER"},{type:"image_url",image_url:{url:"IMAGE_MARKER"}}]},
    {role:"assistant",content:"ANSWER_MARKER [1]",libraryContext:"PASSAGE_MARKER",webQuery:"QUERY_MARKER",
      webSources:[{provider:"personal",index:1,title:"SOURCE_MARKER"}]},
  ]};
  const {revision} = await request("llm/save-conversation",{session,conversation,revision:null});
  const saved = await fs.readFile(path.join(studio,"app/chat-history/audit.json"),"utf8");
  for (const expected of ["QUESTION_MARKER","ANSWER_MARKER","SOURCE_MARKER"]) assert.ok(saved.includes(expected));
  assert.doesNotMatch(saved,/(PASSAGE|QUERY|IMAGE)_MARKER/);
  const result = await request("library/search",{query:"SEARCH_MARKER",ids:["personal:all"]});
  assert.deepEqual(result.sources,[]);
  assert.deepEqual(result.warnings,[]);
  await request("llm/delete-conversation",{session,id:"audit",revision});
  assert.deepEqual((await request("llm/conversations")).conversations,[]);
  await wait(50);
  assert.doesNotMatch(log,/_MARKER|OUTBOUND_HTTP/);
});
