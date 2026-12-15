const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createChatHistory } = require("../server/chat-history.cjs");

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pepper-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "chat-history");
  fs.mkdirSync(dir);
  return { dir, file: path.join(dir, "one.json"), history: createChatHistory(dir) };
}

const chat = { id: "one", title: "First", messages: [{ role: "user", content: "Hello" }] };

test("whole chat survives restart and stale edits or deletes cannot replace it", t => {
  const { dir, history } = setup(t);
  const first = history.save(chat, null);
  const fresh = createChatHistory(dir);
  assert.equal(fresh.list().conversations[0].revision, first);
  assert.throws(() => fresh.checkSession(history.list().session), /restarted/);
  const second = fresh.save({ ...chat, title: "Second" }, first);
  assert.throws(() => fresh.save(chat, first), /changed/);
  assert.throws(() => fresh.remove(chat.id, first), /changed/);
  assert.equal(fresh.list().conversations[0].title, "Second");
  fresh.remove(chat.id, second);
  assert.throws(() => fresh.save(chat, second), /changed/);
  assert.deepEqual(fresh.list().conversations, []);
});

for (const operation of ["writeFileSync", "renameSync"]) {
  test("failed " + operation + " leaves previous JSON and permits retry", t => {
    const { dir, history, file } = setup(t);
    const previous = history.save(chat, null);
    const mock = t.mock.method(fs, operation, () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    assert.throws(() => history.save({ ...chat, title: "Next" }, previous), /denied/);
    mock.mock.restore();
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), chat);
    assert.deepEqual(fs.readdirSync(dir), ["one.json"]);
    assert.equal(createChatHistory(dir).list().conversations[0].revision, previous);
    history.save({ ...chat, title: "Next" }, previous);
    assert.equal(history.list().conversations[0].title, "Next");
  });
}

test("unreadable and interrupted records are reported and never imported or erased", t => {
  const { dir, history } = setup(t);
  history.save(chat, null);
  fs.writeFileSync(path.join(dir, "broken.json"), "{");
  fs.writeFileSync(path.join(dir, "wrong.json"), JSON.stringify(chat));
  fs.writeFileSync(path.join(dir, "one.json.00000000-0000-0000-0000-000000000000.tmp"), "{}");
  const result = history.list();
  assert.deepEqual(result.unreadable.sort(), ["broken.json", "wrong.json"]);
  assert.equal(result.interrupted, 1);
  assert.equal(result.conversations.length, 1);
  assert.throws(() => history.save({ ...chat, id: "broken" }, null), /changed/);
  assert.throws(() => history.remove("../one", null), /Invalid/);
  assert.equal(fs.readFileSync(path.join(dir, "broken.json"), "utf8"), "{");
});

test("first use creates a missing history directory and failed reads are not empty lists", t => {
  const { dir, history } = setup(t);
  fs.rmdirSync(dir);
  assert.deepEqual(history.list().conversations, []);
  const mock = t.mock.method(fs, "readdirSync", () => { throw new Error("unavailable"); });
  assert.throws(() => history.list(), /unavailable/);
  mock.mock.restore();
  assert.deepEqual(history.list().conversations, []);
});

test("two roots keep conversations and custom prompts separate from browser preferences", async t => {
  const { dir, history } = setup(t);
  const other = setup(t).history;
  history.savePrompt("Personal instruction");
  history.save(chat, null);
  assert.equal(createChatHistory(dir).list().systemPrompt, "Personal instruction");
  assert.equal(other.list().systemPrompt, undefined);
  assert.deepEqual(other.list().conversations, []);
  const { browserPreferences } = await import("../../app/frontend/src/services/chatHistory.js");
  assert.deepEqual(browserPreferences({ systemPrompt: "Private", threads: 4 }), { threads: 4 });
});

async function client(write, load = async () => ({ session: "session", conversations: [] })) {
  const { createChatStore } = await import("../../app/frontend/src/services/chatHistory.js");
  const store = createChatStore(load, write);
  await store.open();
  return store;
}

test("rapid saves and delete run in order and a late reply cannot recreate the chat", async () => {
  const events = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const store = await client(async (action, body) => {
    events.push([action, body.revision]);
    await gate;
    return { revision: String(events.length) };
  });
  store.save("one", [], "model", "First");
  store.save("one", chat.messages, "model");
  const deleted = store.remove("one");
  await Promise.resolve();
  assert.equal(events.length, 1);
  release();
  assert.equal(await deleted, true);
  store.save("one", chat.messages, "model");
  assert.deepEqual(events, [["save-conversation", null], ["save-conversation", "1"], ["delete-conversation", "2"]]);
  assert.deepEqual(store.getSnapshot().conversations, []);
  assert.equal(store.getSnapshot().pending, 0);
});

test("retry uses the latest messages, strips images and preserves state after failed delete", async () => {
  let last;
  let full = true;
  const store = await client(async (action, data) => {
    if (full || action === "delete-conversation") throw new Error("denied");
    last = data;
    return { revision: "saved" };
  });
  await store.save("one", [], "model", "First");
  const messages = [{ role: "user", content: [{ type: "image_url", image_url: "private" }] }];
  await store.save("one", messages, "model");
  assert.equal(store.getSnapshot().failures.length, 1);
  full = false;
  await store.retry("one");
  assert.equal(store.getSnapshot().failures.length, 0);
  assert.equal(last.conversation.title, "First");
  assert.doesNotMatch(JSON.stringify(last), /private/);
  assert.match((await store.remove("one")).error, /denied/);
  assert.equal(store.getSnapshot().conversations[0].messages, messages);
});

test("failed history load stays visible and retries without posting browser chats", async () => {
  let attempts = 0;
  const store = await client(() => assert.fail("unexpected write"), async () => {
    if (++attempts === 1) throw new Error("offline");
    return { session: "second", conversations: [] };
  });
  assert.equal(store.getSnapshot().loadError, "offline");
  await store.open();
  assert.equal(store.getSnapshot().loadError, "");
  assert.deepEqual(store.getSnapshot().conversations, []);
});
