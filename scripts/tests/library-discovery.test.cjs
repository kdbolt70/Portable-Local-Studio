const { test } = require("node:test");
const assert = require("node:assert/strict");
const helpers = import("../../app/frontend/src/services/library.js");
const { listLibraries, lookupSources } = require("../search/library");

const book = { id: "soma:manuals", title: "Home maintenance", provider: "soma", type: "curated", searchable: true,
  files: [
    { title: "Solar source", filename: "power.pdf", url: "/power", publisher: "Field" },
    { title: "Power", filename: "battery.pdf", url: "/battery", publisher: "Field" },
  ] };

test("Home ranks available collections consistently and keeps prompts local to displayed topics", async () => {
  const { featuredSources, homePrompts } = await helpers;
  const outage = { ...book, id: "soma:power-outages", title: "Power outages", description: "Preparation", count: 2 };
  const site = { id: "wiki", title: "Wikipedia", searchable: false };
  const mine = { id: "personal:all", title: "My documents", provider: "personal", type: "personal", count: 1 };
  const featured = { id: "featured", title: "Reference", featured: true };
  const inventory = [mine, site, outage, featured, { ...site }, { ...mine, count: 0 },
    { ...outage, id: "missing", available: false }, { id: "file", title: "archive.zim" }];
  const cards = [featured, outage, site, mine];
  assert.deepEqual(featuredSources(inventory), cards);
  assert.deepEqual(featuredSources(inventory.reverse()), cards);
  assert.equal(featuredSources([...inventory, { id: "another", title: "Atlas" }]).length, 4);
  assert.match(homePrompts(cards)[0], /power outage/);
  assert.doesNotMatch(homePrompts([]).join(" "), /power outage|my documents/);
  assert.deepEqual(featuredSources([{ ...mine, count: 0 }, { ...outage, count: 0 }]), []);
});

test("metadata matches and indexed passages share a row, scoped by approved membership", async () => {
  const { searchRows, librarySource, categoryOf } = await helpers;
  const hits = [
    { provider: "soma", url: "/power", title: "Solar source", excerpt: "power here", passages: [{ line: 40 }] },
    { provider: "soma", url: "/other", title: "Other", excerpt: "power there" },
  ];
  const { sources } = searchRows([book], hits, "power", "relevance");
  assert.deepEqual(sources.map(item => item.title), ["Power", "Solar source"]);
  assert.equal(sources[1].location, "/power#search=power");
  assert.equal(sources[1].passages[0].line, 40);
  assert.equal(sources[1].page, undefined);
  assert.equal(searchRows([book], [], "power.pdf", "name").sources.length, 1);
  assert.equal(searchRows([book], [], "maintenance", "name").groups.length, 1);
  assert.equal(searchRows([book], [], "maintenance", "name", book.id).groups.length, 0);
  assert.equal(librarySource(book, book.files[0]).location, "/power");
  assert.equal(categoryOf({ ...book, title: "My documents" }), "curated");
  assert.equal(categoryOf({ ...book, type: "personal" }), "personal");
});

test("phrase highlighting preserves punctuation and treats metacharacters as text", async () => {
  const { highlightTerms } = await helpers;
  assert.deepEqual("Food Food safety".match(highlightTerms('"food safety"')), ["Food safety"]);
  assert.deepEqual("a+b (test)".match(highlightTerms("a+b (test)")), ["a+b (test)"]);
  assert.equal(highlightTerms(""), null);
});

test("website metadata and paged snippets come from local feeds without fetching article bodies", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async url => {
    assert.equal(url.origin, "http://127.0.0.1:15421");
    if (url.pathname.startsWith("/catalog/")) return new Response(
      '<entry><title>Site</title><summary>A &amp; B</summary><language>eng</language>' +
      '<articleCount>20000</articleCount><dc:issued>2024-01-02T00:00:00Z</dc:issued>' +
      '_ftindex:yes<link href="/content/wiki"/></entry>');
    assert.equal(url.pathname, "/search");
    calls.push(url);
    return new Response('<opensearch:totalResults>40</opensearch:totalResults>' +
      '<item><title>Solar</title><link>/content/wiki/Solar</link>' +
      '<description>About <b>solar</b> power.</description></item>' +
      '<item><title>Other</title><link>https://example.org/</link></item>');
  });
  const [site] = await listLibraries();
  assert.equal(site.articles, 20000);
  assert.equal(site.description, "A & B");
  assert.equal(site.issued, "2024-01-02");
  const result = await lookupSources('"solar power"', ["wiki"]);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].excerpt, "About solar power.");
  assert.equal(result.sources[0].articlePath, "/content/wiki/Solar");
  assert.equal(result.next, 24);
  assert.equal((await lookupSources('"solar power"', ["wiki"], result.next)).next, undefined);
  assert.equal(calls[1].searchParams.get("start"), "24");
  assert.equal(calls[1].searchParams.get("pattern"), '"solar power"');
  assert.equal(calls[1].searchParams.get("books.name"), "wiki");
});
