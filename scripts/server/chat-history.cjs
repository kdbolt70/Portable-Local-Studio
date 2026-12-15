const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

// Stay on the same filesystem. If writing, flushing or replacing fails, the
// previous JSON stays intact. Never unlink it to work around a locked file.
function writeJson(file, value) {
  const temporary = file + "." + randomUUID() + ".tmp";
  const data = JSON.stringify(value, null, 2);
  try {
    fs.writeFileSync(temporary, data, { flag: "wx", flush: true });
    fs.renameSync(temporary, file);
    return digest(data);
  } catch (error) {
    if (error.code !== "EEXIST") {
      try { fs.unlinkSync(temporary); } catch { /* may remain after disconnect */ }
    }
    throw error;
  }
}

function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}

function validChat(chat, id) {
  return chat?.id === id && typeof chat.title === "string" && Array.isArray(chat.messages) &&
    chat.messages.every(m => ["user", "assistant", "system"].includes(m?.role) &&
      (typeof m.content === "string" || (Array.isArray(m.content) && m.content.every(part =>
        part && typeof part === "object" && (part.text == null || typeof part.text === "string")))));
}

function createChatHistory(directory) {
  // A browser tab may survive a server restart on a different drive.
  // This identifies the running instance, not a user or a credential.
  const session = randomUUID();
  const promptFile = path.join(directory, "../config/chat-prompt.json");
  function fileFor(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}$/.test(id)) {
      throw new Error("Invalid chat ID.");
    }
    return path.join(directory, id + ".json");
  }

  function list() {
    // Report storage failures to the UI, keeping Studio available for retry.
    if (!fs.existsSync(directory)) fs.mkdirSync(directory);
    const conversations = [];
    const unreadable = [];
    let interrupted = 0;
    for (const name of fs.readdirSync(directory)) {
      if (name.startsWith("._")) continue;
      if (/\.json\.[0-9a-f-]{36}\.tmp$/i.test(name)) interrupted++;
      if (!name.endsWith(".json")) continue;
      try {
        const id = name.slice(0, -5);
        const file = fileFor(id);
        if (!fs.lstatSync(file).isFile()) throw new Error("Not a chat file");
        const raw = fs.readFileSync(file, "utf8");
        const chat = JSON.parse(raw);
        if (!validChat(chat, id)) throw new Error("Invalid chat");
        conversations.push({ ...chat, revision: digest(raw) });
      } catch {
        unreadable.push(name);
      }
    }
    conversations.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
    let systemPrompt;
    try {
      systemPrompt = JSON.parse(fs.readFileSync(promptFile, "utf8")).systemPrompt;
      if (typeof systemPrompt !== "string") throw new Error("Invalid saved prompt");
    } catch (error) {
      if (error.code !== "ENOENT") unreadable.push("config/chat-prompt.json");
    }
    return { conversations, unreadable, interrupted, session, systemPrompt };
  }

  function checkSession(expected) {
    if (expected !== session) throw new Error("Studio restarted. Copy unsaved text before reloading this tab.");
  }

  // Check and replace synchronously within one server turn. A second tab
  // cannot overwrite a newer edit or resurrect a chat that was deleted.
  function current(id, revision) {
    const file = fileFor(id);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error("Chat file unavailable.");
    const actual = stat ? digest(fs.readFileSync(file)) : null;
    if (actual !== revision) throw new Error("Chat changed on disk. Copy unsaved text before reloading this tab.");
    return file;
  }

  function save(chat, revision) {
    if (!validChat(chat, chat.id)) throw new Error("Invalid chat data.");
    const file = current(chat.id, revision);
    return writeJson(file, chat);
  }

  function remove(id, revision) {
    const file = current(id, revision);
    if (revision !== null) fs.unlinkSync(file);
  }

  function savePrompt(systemPrompt) {
    if (typeof systemPrompt !== "string") throw new Error("Invalid system prompt.");
    fs.mkdirSync(path.dirname(promptFile), { recursive: true });
    writeJson(promptFile, { systemPrompt });
  }

  return { list, checkSession, save, remove, savePrompt };
}

module.exports = { createChatHistory };
