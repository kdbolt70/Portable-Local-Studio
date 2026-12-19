const { test } = require("node:test");
const assert = require("node:assert/strict");
const helpers = import("../../app/frontend/src/services/library.js");
const discovery = import("../../app/frontend/src/services/discovery.js");

test("Ask Pepper resolves article and website scopes without a provider on the catalog entry",async()=>{
  const {askScopes,librarySource}=await helpers;
  const {bookmark,restoreSaved}=await discovery;
  const site={id:"wiki",title:"Wikipedia",searchable:true};
  const articlePath="/content/wiki/Tahoe";
  const source=librarySource(site,null,{title:"Tahoe",url:"http://127.0.0.1:15421"+articlePath,articlePath});
  for (const row of [source,...restoreSaved([bookmark(source)],[site])]) {
    assert.deepEqual(askScopes(row,site).map(s=>[s.kind,s.label]),
      [["article","This article"],["website","All of Wikipedia"]]);
  }
  assert.deepEqual(askScopes(librarySource(site),site).map(s=>s.kind),["website"]);
  assert.deepEqual(askScopes(source,{...site,searchable:false}),[]);
});

test("PDF collection scope requires another AI-enabled document",async()=>{
  const {askScopes,librarySource}=await helpers;
  const manual={url:"/manual",role:"documents",title:"Manual"};
  const poster={url:"/poster",role:"resources",title:"Poster"};
  const group={provider:"soma",title:"Repair",searchable:true,files:[manual,poster]};
  const scopes=file=>askScopes(librarySource(group,file),group).map(s=>s.kind);
  assert.deepEqual(scopes(poster),[]);
  assert.deepEqual(scopes(manual),["pdf"]);
  group.files.push({...manual,url:"/supplement"});
  assert.deepEqual(scopes(manual),["pdf","collection"]);
});

test("personal options honor AI permission for both the result and its siblings",async()=>{
  const {askScopes,librarySource}=await helpers;
  const pdf={url:"/a",policy:"ai",status:"ai",ext:"pdf",groups:[]};
  const other={...pdf,url:"/b",ext:"txt",policy:"search",status:"ready"};
  const group={provider:"personal",type:"personal",title:"My documents",searchable:true,files:[pdf,other]};
  const scopes=file=>askScopes(librarySource(group,file),group).map(s=>s.label);
  assert.deepEqual(scopes(pdf),["This document"]);
  assert.deepEqual(scopes(other),[]);
  other.status="ai";
  assert.deepEqual(scopes(other),[]);
  other.policy="ai";
  assert.deepEqual(scopes(pdf),["This document","My documents"]);
  assert.deepEqual(scopes(other),["My documents"]);
});

test("subjects overlap without duplicating files and filters match a single record", async ()=>{
  const {optionsFor,matchesFilters} = await discovery;
  const guide = {title:"Generator repair",publisher:"Agency",editionOrMetadata:"2021 edition"};
  const b = {provider:"soma",type:"curated",title:"Technical",region:"US",files:[
    guide, {publisher:"Other",editionOrMetadata:"PDF created 2025-01-01"}]};
  const options = optionsFor([b]);
  assert.deepEqual(options.subject,["Home & Repair","Power & Electronics"]);
  assert.deepEqual(options.year,["2021"]);
  assert.ok(matchesFilters(b,guide,{publisher:"Agency",region:"US",year:"2021",origin:"Included",format:"PDF"}));
  assert.ok(!b.files.some(f=>matchesFilters(b,f,{publisher:"Other",year:"2021"})));
});

test("saved records resolve live metadata and never replay arbitrary stored links", async ()=>{
  const {bookmark,restoreSaved} = await discovery;
  const {librarySource} = await helpers;
  const file = {title:"Poster",role:"resources",pages:2,url:"/pdf/1"};
  const b = {id:"soma:example",type:"curated",provider:"soma",title:"Example",searchable:true,files:[file]};
  const source = librarySource(b,file,{excerpt:"private"},"search term");
  const saved = bookmark(source);
  assert.deepEqual(saved,{url:file.url,library:b.id});
  assert.match(source.detail,/2 pages/);
  assert.equal(restoreSaved([saved],[b])[0].viewOnly,true);
  assert.deepEqual(restoreSaved([saved],[]),[]);
  const site = {id:"wiki",title:"Encyclopedia",provider:"kiwix"};
  const article = {title:"Topic",library:"wiki",provider:"kiwix",articlePath:"/content/wiki/topic",
    url:"http://127.0.0.1:15421/content/wiki/topic"};
  assert.equal(restoreSaved([bookmark(article)],[site])[0].title,"Topic");
  assert.deepEqual(restoreSaved([{...article,url:"https://example.com"}],[site]),[]);
});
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
