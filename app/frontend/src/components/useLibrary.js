import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { categoryOf } from "../services/library";

const initial = { category: "all", book: null, query: "", draft: "", order: "name", filters: {}, saved: false,
  selected: "", limits: {}, expanded: {}, top: 0 };

export function useLibraryNavigation(lookup, visible) {
  const scroll = useRef(null);
  const visits = useRef(new Map());
  const [view, setView] = useState(initial);
  const position = useRef(0);
  const current = useRef(view);
  const key = useRef(null);
  const restore = useRef(null);

  function save() {
    const snapshot = { ...current.current, top: position.current };
    if (key.current) visits.current.set(key.current, snapshot);
    return snapshot;
  }

  function show(next) {
    current.current = next;
    restore.current = next.top;
    setView(next);
  }

  // Keep search terms and source information out of URLs and persistent history.
  function navigate(next) {
    if (!key.current) {
      key.current = crypto.randomUUID();
      history.replaceState({ library: key.current }, "");
    }
    save();
    key.current = crypto.randomUUID();
    history.pushState({ library: key.current }, "");
    if (visits.current.size > 50) visits.current.delete(visits.current.keys().next().value);
    show({ ...initial, ...next });
  }

  function patch(changes) {
    setView(previous => ({ ...previous, ...changes }));
  }

  useLayoutEffect(() => { current.current = view; }, [view]);
  useEffect(() => {
    function pop(event) {
      save();
      if (location.hash !== "#/library") return;
      key.current = event.state?.library;
      if (visits.current.has(key.current)) show(visits.current.get(key.current));
    }
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useLayoutEffect(() => {
    if (!lookup) return;
    save();
    key.current = null;
    show({ ...initial, ...lookup.scope, draft: lookup.query, query: lookup.query, order: lookup.query ? "relevance" : "name" });
  }, [lookup]);
  useLayoutEffect(() => {
    if (!visible || restore.current === null) return;
    scroll.current.scrollTop = restore.current;
    position.current = scroll.current.scrollTop;
    restore.current = null;
  });

  function submit(draft, scope = view) {
    const query = draft.trim();
    if (!query) {
      if (!view.query) return patch({ draft: "" });
      return navigate(view.browse || { category: view.category, book: view.book });
    }
    const browse = view.browse || { ...save(), draft: "", query: "" };
    navigate({ category: scope.category, book: scope.book, filters: scope.filters || {}, saved: !!scope.saved,
      query, draft: query, order: "relevance", browse });
  }

  return { view, patch, navigate, submit, save, scroll,
    onScroll: event => { if (visible) position.current = event.currentTarget.scrollTop; } };
}

async function request(path, options) {
  const response = await fetch("/api/library/" + path, { cache: "no-store", ...options });
  if (!response.ok) throw Error("Library unavailable");
  return response.json();
}

const empty = { libraries: [], warnings: [], sources: [] };
const unavailable = {
  personal: "Personal documents unavailable. Check the drive and refresh.",
  soma: "Documents are unavailable. Check the drive and start the document service, then refresh.",
  kiwix: "Offline websites are unavailable. Start the offline website service, then refresh.",
};

export function useLibraryProvider(provider, visible, revision, { category, book, query, saved }) {
  const [catalog, setCatalog] = useState(null);
  const [result, setResult] = useState(null);
  const cache = useRef(new Map());
  const active = useRef(null);
  const ready = catalog?.revision === revision;
  const data = ready || (provider === "personal" && catalog) ? catalog : empty;

  useEffect(() => {
    if (!visible || ready) return;
    const controller = new AbortController();
    cache.current.clear();
    request(provider, { signal: controller.signal })
      .then(value => {
        if (!controller.signal.aborted) setCatalog({ ...value, revision });
      }).catch(() => {
        if (!controller.signal.aborted) setCatalog({ ...empty, revision, warnings: [unavailable[provider]] });
      });
    return () => controller.abort();
  }, [visible, revision, ready, provider]);

  // A status poll is not a new visit. Keep the current rows and search alive
  // while the worker runs, and refresh hits only when the index changes.
  useEffect(() => {
    if (!visible || !ready || provider !== "personal" || !catalog.pending) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = await request(provider, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const searchable = value => value.libraries[0].files
          .filter(file => ["ready", "partial", "ai"].includes(file.status)).map(file => file.id).join(",");
        const changed = searchable(catalog) !== searchable(next);
        if (changed) cache.current.clear();
        setCatalog({ ...next, revision, indexRevision: (catalog.indexRevision || 0) + Number(changed) });
      } catch {
        if (!controller.signal.aborted) setCatalog({ ...catalog, warnings: [unavailable[provider]] });
      }
    }, 2000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [visible, ready, provider, catalog, revision]);

  const books = useMemo(() => data.libraries.filter(item =>
    (category === "all" || categoryOf(item) === category) && (!book || book === item.id)),
  [data, category, book]);
  const ids = useMemo(() => {
    const matches = books.filter(item => item.searchable).map(item => item.id);
    return matches.includes("personal:all") ? ["personal:all"] : matches;
  }, [books]);
  const searchKey = !saved && ready && query && (ids.length || provider === "personal") ?
    JSON.stringify([revision, category, book, query]) : "";
  const current = result?.key === searchKey ? result : cache.current.get(searchKey);

  async function load(start = 0) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    // Keep matching rows in place during a background refresh. Only a new
    // search or an explicit request for more results needs a loading message.
    const previous = current?.sources || [];
    setResult({ key: searchKey, sources: previous, busy: !!start || !current || current.busy });
    try {
      const response = await request("search", {
        signal: controller.signal, method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, ids, start }),
      });
      if (controller.signal.aborted) return;
      const next = { ...response, key: searchKey, sources: start ? [...previous, ...response.sources] : response.sources };
      if (cache.current.size >= 10) cache.current.delete(cache.current.keys().next().value);
      cache.current.set(searchKey, next);
      setResult(next);
    } catch {
      if (!controller.signal.aborted) setResult({ key: searchKey, sources: previous, warnings: [unavailable[provider]] });
    }
  }

  useEffect(() => {
    if (!searchKey) setResult(null);
    else if (!ids.length) setResult({ key: searchKey, sources: [] });
    else if (cache.current.has(searchKey)) setResult(cache.current.get(searchKey));
    else load();
    return () => active.current?.abort();
  }, [searchKey, data.indexRevision]);

  return {
    catalog: data, all: data.libraries, books, sources: current?.sources || empty.sources,
    busy: data === empty || !!(searchKey && ids.length && (!current || current.busy)),
    warnings: [...data.warnings, ...(current?.warnings || [])].map(message =>
      /SOMA|Kiwix|HTTP|Unexpected/.test(message) ? unavailable[provider] : message),
    more: current?.next ? () => load(current.next) : null,
  };
}
