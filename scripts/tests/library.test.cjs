const { test } = require("node:test");
const assert = require("node:assert/strict");
const { listLibraries, searchLibrary, lookupSources } = require("../search/library");

const feed = ["wiki", "coffee", "browse"].map(id =>
  '<entry><title>' + (id === "coffee" ? "Coffee Q&amp;A" : id) + '</title>' +
  '<tags>' + (id === "coffee" ? "_category:stack_exchange;" : "") +
  '_ftindex:' + (id === "browse" ? "no" : "yes") + '</tags>' +
  '<link href="/content/' + id + '"/></entry>').join("");
const item = (path, title) => "<item><title>" + title + "</title><link>" + path + "</link></item>";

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
    return new Response("event: web_sources\ndata: " + JSON.stringify({ sources, library_warnings }) + "\n\n" +
      'data: {"choices":[{"delta":{"content":"Plant [1]"}}]}\n\ndata: [DONE]\n\n');
  });
  for (const chat of [chatWithLlm, streamChatWithLlm]) {
    const reply = await chat([{ role: "user", content: "Plant" }], { libraryIds: ["wiki"] });
    assert.deepEqual(reply.webSources, sources);
    assert.deepEqual(reply.libraryWarnings, ["Unavailable site"]);
    assert.equal(reply.content, "Plant [1]");
  }
});
