import { listLlmConversations, updateHistory } from "./api.js";

export const defaultPrompt = "You are a helpful local AI assistant.";

// Leave legacy browser data untouched. Keep content out of the shared profile.
export function browserPreferences({ systemPrompt, ...preferences }) {
  return preferences;
}

function compact(chat) {
  return {
    ...chat,
    messages: chat.messages.map(message => !Array.isArray(message.content) ? message : {
      ...message,
      content: message.content.map(item => item.type === "image_url"
        ? { type: "text", text: "[Attached image omitted from saved chat history]" } : item),
    }),
  };
}

// One store per mounted app. Each conversation owns an ordered chain of disk
// operations. React rendering and StrictMode updater replays never issue writes.
export function createChatStore(load = listLlmConversations, write = updateHistory) {
  let state = { conversations: [], unreadable: [], failures: [], pending: 0 };
  const listeners = new Set();
  const revisions = new Map();
  const tails = new Map();
  const removed = new Set();
  const failures = new Map();
  let loading;
  function publish(changes = {}) {
    state = { ...state, ...changes, pending: tails.size, failures: [...failures.values()] };
    for (const listener of listeners) listener();
  }

  function open() {
    if (loading || state.session) return loading;
    publish({ loadError: "" });
    loading = load().then(data => {
      for (const chat of data.conversations) revisions.set(chat.id, chat.revision);
      publish(data);
    }).catch(error => publish({ loadError: error.message }))
      .finally(() => { loading = null; });
    return loading;
  }

  function queue(id, operation) {
    const task = (tails.get(id) || Promise.resolve()).then(operation).finally(() => {
      if (tails.get(id) === task) tails.delete(id);
      publish();
    });
    tails.set(id, task);
    publish();
    return task;
  }

  function persist(chat) {
    const { id } = chat;
    failures.delete(id);
    return queue(id, async () => {
      try {
        const result = await write("save-conversation", {
          session: state.session, revision: revisions.get(id) ?? null, conversation: compact(chat),
        });
        revisions.set(id, result.revision);
        failures.delete(id);
      } catch (err) {
        failures.set(id, { id, title: chat.title, message: err.message });
      }
    });
  }

  function save(id, messages, model, title) {
    if (!state.session || removed.has(id)) return;
    const previous = state.conversations.find(c => c.id === id);
    const chat = { ...previous, id, model, messages, timestamp: Date.now(), title: title || previous?.title || "Chat Session" };
    publish({ conversations: [chat, ...state.conversations.filter(c => c.id !== id)] });
    return persist(chat);
  }

  function retry(id) {
    const latest = state.conversations.find(c => c.id === id);
    if (latest && failures.has(id) && !removed.has(id)) return persist(latest);
  }

  function remove(id) {
    if (removed.has(id)) return;
    // Ignore a late stream completion even after the disk deletion finishes.
    removed.add(id);
    return queue(id, async () => {
      try {
        await write("delete-conversation", { id, session: state.session, revision: revisions.get(id) ?? null });
        revisions.delete(id);
        failures.delete(id);
        publish({ conversations: state.conversations.filter(c => c.id !== id) });
        return true;
      } catch (error) {
        removed.delete(id);
        return { error: error.message };
      }
    });
  }

  return {
    getSnapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    open, save, retry, remove, isRemoved: id => removed.has(id),
  };
}
