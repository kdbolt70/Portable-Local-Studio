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

test("automatic ranking excludes conflicting numbers, weak passages and duplicates", () => {
  const make = (title, excerpt) => ({ source: { url: title, title, provider: "kiwix", library: "wiki" }, excerpt });
  const right = make("Apollo 12", "Apollo 12 lunar mission");
  assert.deepEqual(selectPassages(words("Apollo 12 mission"), [
    make("Apollo 13 mission", "Apollo 12 mission"), make("Theatre","Apollo"), right, right,
  ]), [right]);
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
  for (const content of ["Hello!", "Help me write a letter", "Summarize [Attached File: x] private",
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
});
