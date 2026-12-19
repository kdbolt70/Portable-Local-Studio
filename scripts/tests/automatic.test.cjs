const test = require("node:test");
const assert = require("node:assert/strict");
const { words, shortlist, selectPassages } = require("../search/automatic.cjs");
const { libraryChat } = require("../search/library");
const { personal } = require("../search/personal.cjs");

test("a growing inventory still selects at most five searchable public sources", () => {
  const docs = Array.from({ length: 40 }, (_, n) => ({
    id: "soma:" + n, type: "curated", provider: "soma", title: "Botany", count: 2, topics: ["plants"],
  }));
  const sites = ["a","b","c","personal:all","Wikipedia"].map(id => ({ id, title: id + " plants", searchable: true }));
  sites.unshift({ id: "browse", title: "plants", searchable: false });
  docs.unshift({ id: "personal:all", title: "plants", provider: "personal", count: 2 });
  assert.deepEqual(shortlist(words("plants"), docs, sites).map(b => b.id), ["soma:0","soma:1","a","b","Wikipedia"]);
});

test("discovery favors intact phrases, exact codes and stable ties", () => {
  const pick = (query, ...sites) => shortlist(words(query), [], sites.map(([id,title,...topics]) =>
    ({id,title,topics,searchable:true}))).map(b => b.id);
  assert.deepEqual(pick("medium wave",["a","Wave medium"],["z","Radio","medium wave"]),["z","a"]);
  assert.deepEqual(pick("AX204",["b","Device","AX2040"],["z","Parts","AX204"]),["z"]);
  assert.deepEqual(pick("RFID",["b","RFID applications"],["z","Tags","RFID"]),["z","b"]);
  assert.deepEqual(pick("system",["a","Heating system"]),[]);
  assert.deepEqual(pick("heating",["c","Heating"],["b","Heating"],["a","Heating"]),["a","b"]);
  assert.deepEqual(pick("pruning",["z","Fruit","prune"]),["z"]);
  assert.deepEqual(pick("RP2040",["raspberrypi.stackexchange.com_en_all_2027-02","Boards"]),
    ["raspberrypi.stackexchange.com_en_all_2027-02"]);
});

test("automatic ranking excludes conflicting numbers, weak passages and duplicates", () => {
  const make = (title, excerpt) => ({ source: { url: title, title, provider: "kiwix", library: "wiki" }, excerpt });
  const right = make("Apollo 12", "Apollo 12 lunar mission");
  assert.deepEqual(selectPassages(words("Apollo 12 mission"), [
    make("Apollo 13 mission", "Apollo 12 mission"), make("Theatre","Apollo"), right, right,
  ]), [right]);
});

const passage = (title, excerpt, library="wikipedia_en") => ({
  source:{title, url:library+"/"+title, provider:library.startsWith("soma:")?"soma":"kiwix", library}, excerpt
});

test("a PDF can be supplemented by a focused article and a second useful page", () => {
  const pdf = passage("Workshop", "Selecting a wood finish", "soma:wood");
  const pages = ["Finish", "Wood care", "Finish types"].map(title =>
    passage(title,"Wood finish instructions for "+title));
  const selected = selectPassages(words("wood finish"),[pdf,...pages,pages[1]]);
  assert.deepEqual(selected,[pdf,pages[0],pages[1]]);
  assert.deepEqual(selectPassages(words("wood finish"),[pdf,
    passage("Finish (film)", "The film shows a wood finish.")]),[pdf]);
  const long = pages.map(p=>({...p,excerpt:p.excerpt+" ".repeat(2200)}));
  assert.equal(selectPassages(words("wood finish"),long).length,1);
});

test("Auto requires current, relevant evidence for safety questions", () => {
  const reference = passage("Frostbite", "Frostbite symptoms appear here.");
  const pick = p => selectPassages(["recognize","frostbite"],[p],"How can I recognize frostbite?");
  assert.deepEqual(pick(reference),[reference]);
  for (const referenceStatus of ["archived","superseded","outdated"]) {
    const old={...reference,source:{...reference.source,referenceStatus}};
    assert.deepEqual(pick(old),[]);
    assert.deepEqual(selectPassages(["frostbite"],[old],"History of polar exploration"),[old]);
  }
  assert.deepEqual(pick(passage("Frostbite","A conference about frostbite.")),[]);
  assert.deepEqual(selectPassages(["sprain","fracture"],[passage("Sprain","About a sprain.")],
    "Compare sprain versus fracture"),[]);
  assert.deepEqual(selectPassages(["dose","sample"],[passage("Sample dose","Sample dose index.")],
    "What is the sample dose?"),[]);
  assert.deepEqual(selectPassages(["aid","burn"],[passage("First aid","Index of burn first aid resources.")],
    "What is first aid for a burn?"),[]);
  assert.deepEqual(selectPassages(["drinking","water","store"],[
    passage("Drinking water", "Store drinking water. Household containers hold 5 gallons and last one year.")],
    "How much drinking water should we store?"),[]);
  const target=passage("Drinking water","Store drinking water. Example allocation: 5 test units per person in 5 gallons.");
  assert.deepEqual(selectPassages(["drinking","water","store"],[target],
    "How much drinking water should we store?"),[target]);
  assert.deepEqual(selectPassages(["ax204","wiring","diagram"],
    [passage("AX2040 wiring diagram","Wiring diagram for AX2040")]),[]);
});

test("weak automatic matches withhold safety answers without exposing citations", async t => {
  // Empty verified document inventory, so an article miss differs from an outage.
  const fs = require("node:fs/promises");
  const read = fs.readFile;
  t.mock.method(fs, "readFile", (file,...args) =>
    file === process.env.PEPPER_COLLECTION_HASHES || String(file).endsWith("collection-hashes.json")
      ? Promise.resolve("{}") : read(file,...args));
  let opened = false;
  t.mock.method(global,"fetch",async url=>{
    if(url.pathname.startsWith("/catalog")) return new Response(
      '<entry><title>Wikipedia</title>_ftindex:yes<link href="/content/wikipedia_en"/></entry>');
    if(url.pathname==="/search") return new Response(
      "<item><title>Earthquake</title><link>/content/wikipedia_en/Earthquake</link></item>");
    if(url.pathname.endsWith("/Earthquake")) {
      opened = true;
      return new Response("<p>The earthquake was the subject of an exhibition at the local history museum.</p>");
    }
    return new Response("[]");
  });
  const result=await libraryChat([{role:"user",content:"What should I do during an earthquake?"}],[],String,true);
  assert.ok(opened);
  assert.equal(result.autoSources.outcome,"miss");
  assert.equal(result.insufficientEvidence,true);
  assert.deepEqual(result.webSources,[]);
});

test("Auto passes the original parsed topic through to ordinary Kiwix search", async t => {
  const queries=[];
  t.mock.method(global,"fetch",async url=>{
    if(url.pathname.startsWith("/catalog")) return new Response(
      '<entry><title>Wikipedia</title>_ftindex:yes<link href="/content/wikipedia_en"/></entry>');
    if(url.pathname==="/search") {
      queries.push(url.searchParams.get("pattern"));
      return new Response("<item><title>Solar panel</title><link>/content/wikipedia_en/Solar_panel</link></item>");
    }
    if(url.pathname==="/content/wikipedia_en/Solar_panel") return new Response(
      "<p>A solar panel uses photovoltaic cells to convert sunlight into electricity.</p>");
    return new Response("[]");
  });
  const result=await libraryChat([{role:"user",content:"What is a solar panel?"}],[],String,true);
  assert.ok(queries.some(q=>q.includes("solar") && q.includes("panel")));
  assert.equal(result.webSources[0].library,"wikipedia_en");
  assert.match(result.libraryContext,/photovoltaic/);
  assert.match(result.messages.at(-1).content,/The sources disagree/);
});

test("automatic Q&A extracts answer text without reader comments", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(
      '<entry><title>Gardening</title>_ftindex:yes _category:stack_exchange<link href="/content/gardening.en"/></entry>');
    if (url.pathname === "/search") return new Response(
      "<item><title>How do I plant carrots?</title><link>/content/gardening.en/questions/1/example</link></item>");
    return new Response('<div data-answerid="1"><div class="s-prose js-post-body">' +
      '<p>Plant carrots in soil according to the instructions on the seed packet.</p></div>' +
      '<li>Reader comment about how to plant carrots should never appear in evidence.</li></div>');
  });
  const result = await libraryChat([{role:"user",content:"How do I grow carrots?"}], [], v => v, true);
  assert.match(result.libraryContext, /seed packet/);
  assert.doesNotMatch(result.libraryContext, /Reader comment/);
  assert.match(result.messages.at(-1).content, /Library passages/);
});

test("automatic skips creative prompts and attachments without opening providers", async t => {
  const fetch = t.mock.method(global, "fetch", async () => { throw Error(); });
  const lookup = t.mock.method(personal, "lookup", async () => []);
  for (const content of ["Hello!", "Calculate 79 times 4.", "Help me write a letter", "Summarize [Attached File: x] private",
    [{ type: "image_url" }, { type: "text", text: "Apollo 12" }]]) {
    const messages = [{role:"user", content}];
    const result = await libraryChat(messages, [], value => typeof value === "string" ? value : value[1].text, true);
    assert.equal(result.autoSources.outcome, "skipped");
    assert.equal(result.messages, messages);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 0);
});

test("unavailable providers allow labeled general answers but no unsupported safety advice", async t => {
  t.mock.method(global, "fetch", async () => { throw Error(); });
  const lookup = t.mock.method(personal, "lookup", async () => []);
  for (const [content, withheld] of [["What is photosynthesis?",false],["Is this safe?",true]]) {
    const result = await libraryChat([{role:"user",content}], [], v => v, true);
    assert.equal(result.autoSources.outcome, "unavailable");
    assert.equal(result.insufficientEvidence, withheld);
    assert.deepEqual(result.webSources, []);
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test("streaming preserves Auto metadata without references and labels the fallback", async t => {
  const { streamChatWithLlm } = await import("../../app/frontend/src/services/api.js");
  const { answerSource } = await import("../../app/frontend/src/services/answerSource.js");
  const meta = { outcome: "miss", count: 1 };
  t.mock.method(global, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.autoSources, true);
    assert.equal(body.useWeb, false);
    return new Response("event: web_sources\ndata: " + JSON.stringify({ sources: [], auto_sources: meta }) +
      '\n\ndata: {"choices":[{"delta":{"content":"Answer"}}]}\n\ndata: [DONE]\n\n');
  });
  const reply = await streamChatWithLlm([], {autoSources:true});
  assert.deepEqual(reply.autoSources, meta);
  const message = { role: "assistant", generationStats: { status: "complete", autoSources: reply.autoSources } };
  assert.equal(answerSource(message).label, "General knowledge");
  assert.equal(answerSource(message).detail, "No matching local references");
  message.generationStats.autoSources.withheld = true;
  assert.equal(answerSource(message).label, "Unable to verify");
  assert.equal(answerSource(message).detail, "Insufficient local evidence");
});
