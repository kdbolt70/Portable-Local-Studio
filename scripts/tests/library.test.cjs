const { test } = require("node:test");
const assert = require("node:assert/strict");
const { listLibraries, searchLibrary, lookupSources } = require("../search/library");

test("local follow-ups retain the previous topic without attachment text or model claims", () => {
  const { libraryQuestion } = require("../search/library");
  const ask = content => libraryQuestion([
    { role: "user", content: "TV remote [Attached File: doc] private text" },
    { role: "assistant", content: "Unverified answer" },
    { role: "user", content },
  ], value => value);
  assert.equal(ask("How do I program it?"), "How do I program it? TV remote");
  assert.equal(ask("Battery size?"), "Battery size?");
  assert.equal(ask("[Attached File: x] secret"), "");
});

const feed = ["wiki", "coffee", "browse"].map(id =>
  '<entry><title>' + (id === "coffee" ? "Coffee Q&amp;A" : id) + '</title>' +
  '<tags>' + (id === "coffee" ? "_category:stack_exchange;" : "") +
  '_ftindex:' + (id === "browse" ? "no" : "yes") + '</tags>' +
  '<link href="/content/' + id + '"/></entry>').join("");
const item = (path, title) => "<item><title>" + title + "</title><link>" + path + "</link></item>";

test("health tests each indexed site, excludes browse-only sites and distinguishes stale search from a dead service", async t => {
  const { libraryHealth } = require("../search/library");
  const { personal } = require("../search/personal.cjs");
  t.mock.method(personal, "health", async () => ({state:"empty", eligible:0}));
  const checked = [];
  let down = false;
  t.mock.method(global, "fetch", async url => {
    if (down || new URL(url).port !== "15421") throw Error("Offline");
    if (url.pathname.startsWith("/catalog/")) return new Response(feed);
    const id = url.searchParams.get("books.name");
    checked.push(id);
    return id === "wiki" ? new Response("DatabaseError", {status:500}) : new Response("<rss></rss>");
  });
  const result = await libraryHealth();
  assert.deepEqual(checked.sort(), ["coffee","wiki"]);
  assert.deepEqual(result.sites, {state:"limited", indexed:1, browse:1, failed:["wiki"]});
  assert.equal(result.state, "limited");
  down = true;
  assert.equal((await libraryHealth()).state,"unavailable");
});

test("answer labels count distinct valid citations and keep unknown history, Web and general chat separate", async () => {
  const { answerSource, expandCitations, retryQuestion } = await import("../../app/frontend/src/services/answerSource.js");
  const answer = (stats,extra={}) => answerSource({role:"assistant",generationStats:{status:"complete",...stats},...extra});
  assert.match(answer({}).label,/No sources recorded/);
  assert.equal(answer({general:true}).retry,true);
  assert.match(answer({web:true}).detail,/No web sources/);
  assert.equal(answer({status:"streaming"}),null);
  const data = {content:"One [1] again [1] and [9]",webSources:[{provider:"kiwix",index:1},{provider:"soma",index:2}]};
  assert.equal(expandCitations("See [1, 2] and [1,2](url)"),"See [1][2] and [1,2](url)");
  assert.match(answer({}, {...data,content:"One [1, 2, 9] again [2]"}).detail,/2 cited/);
  assert.match(answer({}, {...data,content:"Uncited assertion."}).notes[0],/no passages/);
  assert.deepEqual(answer({}, {...data,content:"Which model?"}).notes,[]);
  assert.match(answer({}, data).notes[0],/matches \[9\]/);
  assert.match(answer({}, {...data,content:"See page 42 [1]."}).notes[0],/page numbers/);
  assert.equal(answer({}, {...data,content:"Supported [1, 2]."}).kind,"cited");
  assert.equal(answer({general:true},{content:"Page 2 [4]"}).kind,"general");
  assert.match(answer({selectionCount:3},data).detail,/3 searched \u00b7 2 supplied \u00b7 1 cited/);
  assert.match(answer({selectionCount:3},{...data,libraryWarnings:["failed"]}).detail,/3 selected/);
  assert.equal(retryQuestion({role:"user",content:"Question?\n[Attached File: private] hidden"}),"Question?");
  assert.equal(retryQuestion({role:"user",content:[{type:"text",text:"Draft"},{type:"image_url"}]}),"Draft");
  assert.equal(retryQuestion({role:"assistant",content:"wrong"}),"");
});

function fixture(t, items) {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    calls.push(url);
    assert.equal(url.origin, "http://127.0.0.1:15421");
    assert.equal(options.redirect, "error");
    if (url.pathname.startsWith("/catalog/")) return new Response(feed);
    if (url.pathname === "/search") return new Response(items);
    if (url.pathname === "/content/wiki/Plant") {
      return new Response('<p>Plants contain chlorophyll and can cover several m<sup>2</sup>.' +
        '<sup class="mw-ref reference"><a href="#cite_note-55"><span>[</span>55<span>]</span></a></sup></p>');
    }
    return new Response('<p>Question text must be excluded from the evidence for an answer.</p>' +
      '<div data-answerid="2"><script>noise</script><p>A fine grind can slow the flow of water through an espresso puck.</p></div>');
  });
  return calls;
}

test("standalone lookup respects scope, empty results and missing full-text indexes", async t => {
  const calls = fixture(t, item("/content/coffee/questions/1/coffee", "Coffee"));
  assert.deepEqual(await lookupSources("water", []), { sources: [], warnings: [] });
  assert.equal(calls.length, 0);
  const missing = await lookupSources("water", ["browse"]);
  assert.match(missing.warnings[0], /index unavailable/);
  assert.equal(calls.length, 1);
  assert.deepEqual(await lookupSources("water", ["wiki"]), { sources: [], warnings: [] });
  assert.deepEqual(calls.at(-1).searchParams.getAll("books.name"), ["wiki"]);
});

test("catalog discovers titles and distinguishes browse-only books", async t => {
  fixture(t);
  const books = await listLibraries();
  assert.equal(books[1].title, "Coffee Q&A");
  assert.equal(books[2].searchable, false);
});

test("local search filters books and rejects tag pages, unrelated links and traversal", async t => {
  const calls = fixture(t,
    item("/content/wiki/Plant", "Plant") + item("https://example.org/", "External") +
    item("/content/coffee/questions/tagged/espresso", "Tag") +
    item("/content/coffee/questions/1/../../../wiki/page", "Wrong book") +
    item("/content/coffee/questions/23/grind", "Grind size"));
  const result = await searchLibrary("In one sentence, how does grind size affect espresso?\n[Attached File: Secret] private", ["coffee"]);
  assert.deepEqual(calls[1].searchParams.getAll("books.name"), ["coffee"]);
  assert.equal(calls[1].searchParams.get("pattern"), "grind size affect espresso");
  assert.equal(calls.length, 3);
  assert.equal(result.sources[0].url, "http://127.0.0.1:15421/content/coffee/questions/23/grind");
  assert.match(result.context, /\[1\] Grind size.*Coffee Q&A/);
  assert.match(result.context, /fine grind/);
  assert.doesNotMatch(result.context, /Question text|noise/);
});

test("Wikipedia footnotes cannot compete with local citations, and exponents survive", async t => {
  fixture(t, item("/content/wiki/Plant", "Plant"));
  const { context } = await searchLibrary("plants", ["wiki"]);
  assert.match(context, /\[1\] Plant/);
  assert.match(context, /chlorophyll.*m\s*2/);
  assert.doesNotMatch(context, /55/);
});

test("multiple selections use repeated filters and fail clearly without article results", async t => {
  const calls = fixture(t, item("/content/wiki/Category:Water", "Category:Water"));
  await assert.rejects(searchLibrary("water", ["wiki", "coffee"]), /No usable passages/);
  assert.deepEqual(calls[1].searchParams.getAll("books.name"), ["wiki", "coffee"]);
  assert.equal(calls.length, 2);
});

test("citation instructions do not replace the website search topic", async t => {
  const calls = fixture(t, item("/content/coffee/questions/23/water", "Water"));
  await searchLibrary("What titles discuss water in the library? Cite one document and one Coffee Q&A article.", ["coffee"]);
  assert.equal(calls[1].searchParams.get("pattern"), "water");
});

test("empty, stale and unindexed selections cannot broaden the search", async t => {
  const calls = fixture(t);
  await assert.rejects(searchLibrary("water", []), /Select/);
  assert.equal(calls.length, 0);
  for (const selection of [["missing"], ["browse"], ["missing", "browse"]]) {
    await assert.rejects(searchLibrary("water", selection), /unavailable/);
  }
  assert.ok(calls.every(url => url.pathname.startsWith("/catalog/")));
});

test("unreachable Kiwix reports a local error", async t => {
  t.mock.method(global, "fetch", async () => { throw new Error("connection refused"); });
  await assert.rejects(searchLibrary("water", ["wiki"]), /Start Kiwix/);
});

test("stale editions cannot replace or broaden the remaining selection", async t => {
  const calls = fixture(t, item("/content/wiki/Plant", "Plant"));
  const result = await searchLibrary("plants", ["retired", "wiki", "browse"]);
  assert.deepEqual(calls[1].searchParams.getAll("books.name"), ["wiki"]);
  assert.deepEqual(result.sources.map(s => s.library), ["wiki"]);
  assert.match(result.warnings.join(" "), /retired.*browse/);
  await assert.rejects(searchLibrary("plants", ["retired"]), /retired/);
});

test("a bad index is isolated and only usable links are numbered", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(feed);
    if (url.pathname === "/search") {
      const ids = url.searchParams.getAll("books.name");
      if (ids.includes("coffee")) return new Response("", { status: 500 });
      assert.deepEqual(ids, ["wiki"]);
      return new Response(item("/content/wiki/Kit", "Kit"));
    }
    return new Response("<p>Ignore this banner even when it mentions the kit several times.</p>" +
      "<main><li>List items inside the article can contain the whole kit checklist.</li></main>");
  });
  const result = await searchLibrary("kit", ["coffee", "wiki"]);
  assert.match(result.warnings[0], /Coffee Q&A.*500/);
  assert.match(result.context, /\[1\].*Kit[\s\S]*checklist/);
  assert.doesNotMatch(result.context, /banner/);
  await assert.rejects(searchLibrary("kit", ["coffee"]), /Coffee Q&A.*500/);
});

test("both chat clients send selection and preserve local source links", async t => {
  const { chatWithLlm, streamChatWithLlm } = await import("../../app/frontend/src/services/api.js");
  const sources = [{ index: 1, title: "Plant", provider: "kiwix", url: "http://127.0.0.1:15421/content/wiki/Plant" }];
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "/api/llm/chat");
    const body = JSON.parse(options.body);
    assert.deepEqual(body.libraryIds, ["wiki"]);
    assert.equal(body.useWeb, false);
    const library_warnings = ["Unavailable site"];
    if (!body.stream) return Response.json({ choices: [{ message: { content: "Plant [1]" } }], web_sources: sources, library_warnings });
    return new Response("event: web_sources\ndata: " + JSON.stringify({ sources, library_warnings, library_context: "[1] Plant\nLeaf" }) + "\n\n" +
      'data: {"choices":[{"delta":{"content":"Plant [1]"}}]}\n\ndata: [DONE]\n\n');
  });
  for (const chat of [chatWithLlm, streamChatWithLlm]) {
    const reply = await chat([{ role: "user", content: "Plant" }], { libraryIds: ["wiki"] });
    assert.deepEqual(reply.webSources, sources);
    if (chat === streamChatWithLlm) assert.equal(reply.libraryContext, "[1] Plant\nLeaf");
    assert.deepEqual(reply.libraryWarnings, ["Unavailable site"]);
    assert.equal(reply.content, "Plant [1]");
  }
});

const wikipediaFeed = '<entry><title>Wikipedia</title><tags>_ftindex:yes</tags><link href="/content/wikipedia_en"/></entry>';

test("conversational overview finds a numbered article by title and uses its introduction", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/search") return new Response(item("/content/wikipedia_en/Show", "Apollo 13: Mission Control"));
    if (url.pathname === "/suggest") {
      assert.equal(url.searchParams.get("term"), "apollo 12");
      return Response.json([{ kind: "path", value: "Apollo 12", path: "Apollo_12" }]);
    }
    if (url.pathname.endsWith("/Show")) return new Response("<p>A theatre show about the Apollo 13 mission and its crew.</p>");
    return new Response("<p>A lunar landing took place in November of 1969 on this flight.</p>" +
      "<p>The astronauts collected samples during their time on the surface.</p>" +
      "<p>The Apollo 12 mission patch shows the crew's naval background.</p>");
  });
  const result = await searchLibrary("Tell me a bit about the apollo 12 mission", ["wikipedia_en"]);
  assert.equal(result.sources.length, 1);
  assert.match(result.context, /November of 1969/);
  assert.doesNotMatch(result.context, /mission patch|theatre/);
});

test("an exact subject survives both the candidate limit and repeated phrase matches", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/suggest") return Response.json([{ kind: "path", value: "Apollo 13", path: "Mission" }]);
    if (url.pathname === "/search") return new Response(Array.from({length: 6}, (_, i) =>
      item("/content/wikipedia_en/Other" + i, "Apollo 13 Mission Archive " + i)).join(""));
    if (url.pathname.endsWith("/Mission")) return new Response("<p>Apollo 13 returned safely after an oxygen tank exploded.</p>");
    return new Response("<p>The Apollo 13 mission archive contains many Apollo 13 mission photos.</p>");
  });
  const result = await searchLibrary("Tell me about the Apollo 13 mission", ["wikipedia_en"]);
  assert.equal(result.sources.length, 1);
  assert.match(result.context, /oxygen tank/);
});

test("an adaptation alone cannot supply a mission overview but its own title is valid", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/suggest") return Response.json([]);
    if (url.pathname === "/search") return new Response(item("/content/wikipedia_en/Show", "Apollo 13: Mission Control"));
    return new Response("<p>Apollo 13: Mission Control is an interactive theatre show about the Apollo 13 mission.</p>");
  });
  await assert.rejects(searchLibrary("Tell me about the Apollo 13 mission", ["wikipedia_en"]), /No usable passages/);
  const result = await searchLibrary("Tell me about Apollo 13: Mission Control", ["wikipedia_en"]);
  assert.match(result.context, /interactive theatre show/);
});

test("a conflicting number loses to a related title without a number", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/suggest") return Response.json([]);
    if (url.pathname === "/search") return new Response(
      item("/content/wikipedia_en/Other", "Apollo 13 mission") +
      item("/content/wikipedia_en/Program", "Apollo program"));
    return new Response("<p>This overview of the Apollo program covers several flights.</p>");
  });
  const result = await searchLibrary("Tell me about the Apollo 12 mission", ["wikipedia_en"]);
  assert.match(result.sources[0].title, /^Apollo program/);
});

test("the complete expedition title still outranks its shorter namesake", async t => {
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/search") return new Response(item("/content/wikipedia_en/Short", "Terra Nova"));
    if (url.pathname === "/suggest") return Response.json([{ kind: "path", value: "Terra Nova Expedition", path: "Long" }]);
    return new Response("<p>This example passage is long enough to qualify for the introduction.</p>");
  });
  const result = await searchLibrary("Tell me a little bit about the Terra Nova Expedition", ["wikipedia_en"]);
  assert.match(result.sources[0].title, /^Terra Nova Expedition/);
});

test("overview preserves the name, merges title results and skips nested infoboxes and namesakes", async t => {
  const requests = [];
  t.mock.method(global, "fetch", async url => {
    requests.push(url);
    if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
    if (url.pathname === "/search") return new Response(item("/content/wikipedia_en/Invasion", "Bay of Pigs Invasion"));
    if (url.pathname === "/suggest") return Response.json([
      { kind: "path", value: "Bay of Pigs (EP)", path: "EP" },
      { kind: "path", value: "Bay of Pigs Invasion", path: "Invasion" },
      { kind: "path", value: "Bay of Pigs", path: "../other/private" },
      { kind: "pattern", value: "Bay of Pigs", path: "ignored" }
    ]);
    return new Response("<table><tr><td><table></table><p>These names in the infobox should never appear in an overview.</p></td></tr></table>" +
      "<p>The Bay of Pigs Invasion was a failed landing in Cuba in April 1961.</p>" +
      "<p>The invasion ended with the defeat of the landing force.</p>" +
      "<p>Bay of Pigs conflict is a phrase repeated later in the article.</p>");
  });
  const result = await searchLibrary("Provide a brief overview of the bay of pigs conflict", ["wikipedia_en"]);
  assert.equal(requests.find(u => u.pathname === "/search").searchParams.get("pattern"), "bay pigs conflict");
  const suggest = requests.find(u => u.pathname === "/suggest");
  assert.equal(suggest.searchParams.get("term"), "bay of pigs");
  assert.equal(suggest.searchParams.get("content"), "wikipedia_en");
  assert.deepEqual(requests.filter(u => u.pathname.startsWith("/content")).map(u => u.pathname),
    ["/content/wikipedia_en/Invasion", "/content/wikipedia_en/EP"]);
  assert.deepEqual(result.sources.map(s => s.title), ["Bay of Pigs Invasion \u2014 Wikipedia"]);
  assert.match(result.context, /April 1961/);
  assert.doesNotMatch(result.context, /infobox|repeated later/);
});

for (const [question, title, viaTitle] of [
  ["Who was Ada Lovelace?", "Ada Lovelace", true],
  ["Give me a short summary of the Battle of Hastings", "Battle of Hastings", false],
]) {
  test("weak full-text hits can be displaced by " + title, async t => {
    const patterns = [];
    const path = title.replaceAll(" ", "_");
    t.mock.method(global, "fetch", async url => {
      if (url.pathname.startsWith("/catalog")) return new Response(wikipediaFeed);
      if (url.pathname === "/suggest") return viaTitle ? Response.json([{kind:"path", value:title, path}]) : new Response("", {status:404});
      if (url.pathname === "/search") {
        patterns.push(url.searchParams.get("pattern"));
        return new Response(!viaTitle && patterns.length === 2 ? item("/content/wikipedia_en/" + path, title) :
          item("/content/wikipedia_en/Other", "Unrelated page"));
      }
      return new Response("<p>" + title + " is mentioned in this sufficiently long example passage.</p>");
    });
    const result = await searchLibrary(question, ["wikipedia_en"]);
    assert.equal(new Set(patterns).size, 2);
    assert.equal(result.sources[0].url, "http://127.0.0.1:15421/content/wikipedia_en/" + path);
  });
}

test("named guide questions prioritize the exact device and exclude reader comments", async t => {
  const { libraryChat } = require("../search/library");
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog/")) return new Response(feed);
    if (url.pathname === "/search") {
      assert.deepEqual(url.searchParams.getAll("books.name"), ["wiki"]);
      return new Response(url.searchParams.get("pattern") === "phone 7 screen"
        ? item("/content/wiki/right", "Phone 7 Screen") : item("/content/wiki/wrong","Phone 17 Screen"));
    }
    return new Response('<main><div data-guide-introduction><p>This is the author introduction to a replacement display.</p></div>' +
      '<li id="s30"><div id="comments-step-30"><p>Reader comments on phone 7 screen replacement tools and parts.</p></div></li>' +
      '<li id="s31"><p>The screen includes all the parts for the front panel.</p></li></main>');
  });
  const messages = [{role:"system", content:"Initial"}, {role:"user", content:"Phone 7 Screen: which parts?"}];
  const result = await libraryChat(messages, ["wiki"], x=>x);
  assert.equal(result.webSources[0].title, "Phone 7 Screen \u2014 wiki");
  assert.match(result.libraryContext, /front panel/);
  assert.doesNotMatch(result.libraryContext, /Reader comments/);
  assert.match(result.messages[0].content, /^Initial.*Cite each claim/s);
  assert.ok(result.messages[1].content.includes(result.libraryContext));
  assert.equal(messages[1].content,"Phone 7 Screen: which parts?");
});

test("a follow-up can recover the original article without carrying assistant claims", async t => {
  const { libraryChat } = require("../search/library");
  const patterns = [];
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog/")) return new Response(feed);
    if (url.pathname === "/search") {
      const pattern = url.searchParams.get("pattern");
      patterns.push(pattern);
      return new Response(pattern === "example mission" ? item("/content/wiki/mission","Example Mission") : "");
    }
    return new Response("<p>Commander Doe led this example mission from the launch until landing.</p>");
  });
  const messages = [
    {role:"user",content:"What was Example Mission?"},
    {role:"assistant",content:"unsupported"},
    {role:"user",content:"Who commanded it?"},
  ];
  const result = await libraryChat(messages, ["wiki"], x=>x);
  assert.ok(patterns.includes("example mission"));
  assert.ok(patterns.every(q=>!q.includes("unsupported")));
  assert.match(result.libraryContext,/Commander Doe/);
});

test("both chat clients send hybrid only on explicit opt-in", async t => {
  const {chatWithLlm,streamChatWithLlm} = await import("../../app/frontend/src/services/api.js");
  const modes = [];
  t.mock.method(global,"fetch",async (url,opts)=>{
    assert.equal(url,"/api/llm/chat");
    const body = JSON.parse(opts.body);
    modes.push(body.hybridSearch);
    return body.stream ? new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
      : Response.json({choices:[{message:{content:"ok"}}]});
  });
  for (const client of [chatWithLlm,streamChatWithLlm]) {
    for (const hybridSearch of [undefined,true,false]) {
      await client([{role:"user",content:"question"}], {libraryIds:["soma:guide"],hybridSearch});
    }
  }
  assert.deepEqual(modes,[undefined,true,undefined,undefined,true,undefined]);
});

test("publisher flags survive passage selection and appear in chat and keyword results", async t => {
  const {libraryChat} = require("../search/library");
  const {referenceLabel, referenceDate, librarySource} = await import("../../app/frontend/src/services/library.js");
  const flag = label => '<details data-guide-flag><summary class="flagTitle">\n' + label + '\n</summary></details>';
  let banner = flag("Archived Guide");
  t.mock.method(global, "fetch", async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(feed.replace("<entry>", "<entry><dc:issued>2026-12-10</dc:issued>"));
    if (url.pathname === "/search") return new Response(item("/content/wiki/Guide/Screen/42", "Screen"));
    if (banner === null) throw Error("Cannot read guide");
    return new Response(banner + "<main><p>The screen assembly is described in this archived guide for the display.</p>" +
      '<div id="comments-step-1">' + flag("Outdated") + "</div></main>");
  });
  const ask = () => libraryChat([{role:"user", content:"Screen"}], ["wiki"], x=>x);
  const chat = await ask();
  assert.match(chat.messages[0].content, /historical sources/);
  assert.match(chat.libraryContext, /\[1\] Screen.*Reference status: archived.*screen assembly/s);
  assert.equal(referenceLabel(chat.webSources[0]), "Archived");
  assert.equal(referenceDate(chat.webSources[0]), "Snapshot 2026-12-10");
  const lookup = async () => (await lookupSources("Screen", ["wiki"])).sources[0];
  banner = flag("Outdated");
  const source = librarySource({ id:"wiki", title:"Wiki" }, null, await lookup());
  assert.equal(referenceLabel(source), "Outdated");
  banner = "<script>" + flag("Archived Guide") + "</script>";
  const plain = await ask();
  assert.equal(referenceLabel(plain.webSources[0]), "");
  assert.doesNotMatch(plain.messages[0].content, /historical sources/);
  banner = null;
  assert.equal(referenceLabel(await lookup()), "Guide status unavailable");
});

test("archived guides can point only to independently supplied alternatives", async t => {
  let href = "../../Guide/Screen/2";
  t.mock.method(global,"fetch",async url => {
    if (url.pathname.startsWith("/catalog")) return new Response(feed);
    if (url.pathname === "/search") return new Response(item("/content/wiki/Guide/Screen/1","Screen") +
      item("/content/wiki/Guide/Screen/2","Screen"));
    assert.match(url.pathname,/\/Guide\/Screen\/[12]$/);
    return new Response(url.pathname.endsWith("/1")
      ? '<details data-guide-flag><summary>Archived Guide</summary></details>' +
        '<p><a href="' + href + '">For the official iFixit guide, follow this link</a>. This screen article has been archived.</p>'
      : '<p>This screen guide describes replacement of the complete display assembly.</p>');
  });
  const lookup = async () => (await searchLibrary("Screen", ["wiki"])).sources;
  const sources = await lookup();
  assert.equal(sources.find(s => s.referenceStatus).officialIndex, sources.find(s => !s.referenceStatus).index);
  for (href of ["../../Guide/Screen/3", "https://example.org/Guide/Screen/2"]) {
    assert.ok((await lookup()).every(s => !s.officialIndex));
  }
});

test("evidence summary combines warnings and distinguishes abstentions from citations", async () => {
  const {answerSource} = await import("../../app/frontend/src/services/answerSource.js");
  const source = {provider:"kiwix",index:1,title:"Guide"};
  const reply = (content, extra={}) => answerSource({role:"assistant",content,webSources:[source],...extra});
  const limited = reply("Page 4 [9, 9] and [1]", {
    libraryWarnings:["Index unavailable", "Index unavailable"],
    webSources:[source,{...source,index:2,referenceStatus:"archived",officialIndex:1}],
  });
  assert.equal(limited.kind,"limited");
  assert.equal(limited.retry,true);
  assert.equal(limited.notes.length,4);
  assert.match(limited.notes[3],/Archived.*official guide in \[1\]/);
  assert.match(reply("The provided passages do not specify a date [1].").notes[0],/missing information/);
  assert.equal(reply("The sources do not say.").notes.length,1);
  const conflicting = reply("The sources disagree about the year [1].");
  assert.equal(conflicting.kind,"limited");
  assert.match(conflicting.notes[0],/conflicting information/);
  assert.match(reply("See [1](url) and `x[1]`").detail,/0 cited/);
  assert.equal(reply("One [1]").retry,false);
  assert.equal(reply("One [1]",{error:true}),null);
  const mode = stats => reply("Text",{webSources:[], generationStats:{status:"complete", ...stats}});
  assert.equal(mode({library:true}).kind,"limited");
  assert.equal(mode({autoSources:{outcome:"matched"}}).kind,"limited");
  assert.equal(mode({general:true,attachment:true,autoSources:{outcome:"skipped"}}).kind,"attachment");
  assert.equal(mode({web:true}).kind,"limited");
  assert.equal(mode({general:true,autoSources:{outcome:"unavailable",withheld:true}}).kind,"withheld");
});
