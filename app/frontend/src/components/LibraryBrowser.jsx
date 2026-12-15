import { useEffect, useRef, useState } from "react";
import { ArrowRight, RefreshCw, Search } from "lucide-react";
import { SourceRow } from "./Launcher";

const filters = { all: "All content", soma: "Documents", kiwix: "Offline websites" };

async function request(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Library unavailable.");
  return data;
}

function originals(books) {
  return books.flatMap(book => book.provider === "soma"
    ? book.files.map(file => ({
      title: file.title, url: file.url, provider: "soma",
      detail: [book.title, file.filename, (file.role === "resources" || !book.searchable) && "View only"].filter(Boolean).join(" · "),
    }))
    : [{ title: book.title, url: `http://127.0.0.1:15421/content/${book.id}/`, provider: "kiwix",
      detail: book.id + ".zim" + (book.searchable ? "" : " · No full-text index") }]);
}

export default function LibraryBrowser({ visible, lookup, onOpen }) {
  const scroll = useRef(null);
  const [catalog, setCatalog] = useState(null);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const [matches, setMatches] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [busy, setBusy] = useState(false);

  function submit(value) {
    setDraft(value);
    setQuery(value.trim());
    setSelected("");
    scroll.current.scrollTop = 0;
  }

  useEffect(() => {
    if (!lookup) return;
    setFilter("all");
    submit(lookup.query);
  }, [lookup]);

  useEffect(() => {
    if (!visible || catalog) return;
    const controller = new AbortController();
    request("/api/library", { signal: controller.signal })
      .then(setCatalog)
      .catch(error => {
        if (!controller.signal.aborted) setCatalog({ libraries: [], warnings: [error.message] });
      });
    return () => controller.abort();
  }, [visible, catalog]);

  useEffect(() => {
    setMatches([]);
    setWarnings([]);
    setBusy(false);
    if (!catalog || !query) return;
    const ids = catalog.libraries.filter(book => book.searchable &&
      (filter === "all" || filter === (book.provider || "kiwix"))).map(book => book.id);
    if (!ids.length) return;
    const controller = new AbortController();
    setBusy(true);
    request("/api/library/search", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, ids }), signal: controller.signal,
    }).then(data => {
      if (controller.signal.aborted) return;
      setMatches(data.sources);
      setWarnings(data.warnings);
    }).catch(error => {
      if (!controller.signal.aborted) setWarnings([error.message]);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [catalog, query, filter]);

  // Viewers that support search fragments can jump to matching text. Never
  // turn a SOMA extracted line number into a PDF page number.
  const rows = new Map(matches.map(item => {
    const fragment = item.provider === "soma" ? "#search=" : "#:~:text=";
    return [item.url, { ...item, location: item.url + fragment + encodeURIComponent(query) }];
  }));
  for (const item of originals(catalog?.libraries || [])) {
    if (filter !== "all" && filter !== item.provider) continue;
    if (!rows.has(item.url) && (item.title + " " + item.detail).toLowerCase().includes(query.toLowerCase())) {
      rows.set(item.url, item);
    }
  }

  return <section hidden={!visible} ref={scroll} aria-label="Library" className="launcher-scroll">
    <div className="library-browser">
      <header><h1>Library</h1>
        <button aria-label="Refresh Library" disabled={!catalog} onClick={() => setCatalog(null)}><RefreshCw size={18} /></button>
      </header>
      <form role="search" onSubmit={event => { event.preventDefault(); submit(draft); }}>
        <Search size={18} />
        <input type="search" value={draft} aria-label="Search Library" maxLength={500}
          placeholder="Search filenames and indexed text" onChange={event => setDraft(event.target.value)} />
        <button className="lookup-submit" aria-label="Search local sources"><ArrowRight size={19} /></button>
      </form>
      <div className="library-filters" role="group" aria-label="Filter sources">
        {Object.entries(filters).map(([id, name]) => <button key={id} aria-pressed={filter === id}
          onClick={() => { setFilter(id); setSelected(""); }}>{name}</button>)}
        <button onClick={() => { setFilter("all"); submit(""); }}>Clear</button>
      </div>
      {query && catalog && <p className="lookup-scope">Searching titles, filenames and indexed text. View-only sources match by name.</p>}
      {[...(catalog?.warnings || []), ...warnings].map((warning, i) =>
        <p key={i} className="library-warning" role="status">{warning}</p>)}
      <h2 role="status">{!catalog ? "Checking local sources…" : busy ? "Searching local indexes…" :
        rows.size ? `${rows.size} source${rows.size === 1 ? "" : "s"}` :
          query ? "No matches. Try fewer words or clear the filters." : "No sources available."}</h2>
      {rows.size > 0 && <div className="source-list">
        {[...rows.values()].map(item => <SourceRow key={item.url} source={item} selected={item.url === selected}
          onOpen={source => { setSelected(source.url); onOpen(source); }} />)}
      </div>}
    </div>
  </section>;
}
