import React, { useEffect, useState } from "react";
import { Library, RefreshCw, X } from "lucide-react";

export default function LibraryPicker({ selected, onChange, onClose, onQuestion, onRetry, hybrid = false, onHybrid, mode = "manual", onMode }) {
  const [books, setBooks] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (mode !== "manual") return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch("/api/library", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load the library.");
        setBooks(data.libraries);
        setWarnings(data.warnings || []);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [revision, mode]);

  // Select all must exclude archives that can be browsed but lack a full-text index.
  const available = books.filter(book => book.searchable).map(book => book.id);
  const missing = selected.filter(id => !available.includes(id));
  const websites = books.filter(book => book.provider !== "soma" && book.provider !== "personal")
    .sort((a, b) => a.title.localeCompare(b.title));
  const groups = [
    ["Personal · only documents available to AI", books.filter(book => book.provider === "personal")],
    ["Document collections", books.filter(book => book.provider === "soma")],
    ["Offline websites", websites],
  ];
  return (
    <section className="library-panel" aria-label="Offline library" onKeyDown={e => {
      if (e.key === "Escape") onClose();
    }}>
      <div className="library-heading">
        <Library size={16} />
        <strong>Offline library</strong>
        {mode === "manual" && <button type="button" disabled={loading} onClick={() => setRevision(n => n + 1)} aria-label="Refresh library">
          <RefreshCw size={15} />
        </button>}
        <button type="button" aria-label="Close library" onClick={onClose}><X size={17} /></button>
      </div>
      {onMode && <div className="source-modes" role="group" aria-label="Source selection">
        {["Automatic", "Manual", "Off"].map(label => {
          const value = label.toLowerCase();
          return <button type="button" key={value} aria-pressed={mode === value}
            onClick={() => onMode(value)}>{label}</button>;
        })}
      </div>}
      {mode === "automatic" && <span>Search relevant collections and offline websites when needed. Personal documents require Manual. Attachments skip automatic search.</span>}
      {mode === "off" && <span>Chat without searching the offline library.</span>}
      {mode === "manual" && <>
      {onMode && !selected.length && <span>Choose at least one source before sending.</span>}
      {loading ? <span role="status">Looking for collections…</span> : error ? <span role="alert">{error}</span> : (
        <>
          {!books.length && !warnings.length && <span>No collections found. Check the drive and refresh.</span>}
          <div className="library-options">
            {onHybrid && selected.some(id => id.startsWith("soma:")) && (
              <div className="library-entry">
                <label>
                  <input type="checkbox" checked={hybrid} onChange={e => onHybrid(e.target.checked)} />
                  Hybrid search for this question (advanced)
                </label>
                <small>Document collections use semantic search by default. Hybrid adds keyword matching and reranking. Extra models can stay in memory.</small>
              </div>
            )}
            {missing.length > 0 && <div role="alert" className="library-warning">
              Unavailable: {missing.map(id => books.find(book => book.id === id)?.title || id).join(", ")}
              <button type="button" onClick={() => onChange(selected.filter(id => available.includes(id)))}>
                Remove unavailable
              </button>
            </div>}
            {warnings.map(warning => <div key={warning} role="status">{warning}</div>)}
            {groups.map(([name, items]) => items.length > 0 && (
              <div key={name} className="library-group">
                <strong>{name}</strong>
                {items.map(book => (
                  <div key={book.id} className="library-entry">
                    <label>
                      <input type="checkbox" disabled={!book.searchable} checked={selected.includes(book.id)}
                        onChange={e => onChange(e.target.checked
                          ? [...selected, book.id] : selected.filter(id => id !== book.id))} />
                      {book.title}{book.provider === "personal" ? " (" + book.eligible + " available)" : !book.searchable && " (browse only)"}
                    </label>
                    {!book.searchable && book.provider !== "soma" && book.provider !== "personal" &&
                      <a href={`http://127.0.0.1:15421/content/${book.id}/`} target="_blank" rel="noreferrer">
                        Open {book.title} ↗
                      </a>}
                    {book.files && <details>
                      <summary>{book.indexed ?? book.files.filter(f => f.role === "documents").length} searchable PDFs · {book.region} · {book.language.toUpperCase()} · Explore</summary>
                      <p>{book.description}</p>
                      {book.searchable && onQuestion && <strong>Try a question</strong>}
                      {book.searchable && onQuestion && book.questions.map(question => (
                        <button type="button" key={question} onClick={() => {
                          if (!selected.includes(book.id)) onChange([...selected, book.id]);
                          onQuestion(question);
                          onClose();
                        }}>{question}</button>
                      ))}
                      <strong>Originals</strong>
                      {book.files.map(file => (
                        <a key={file.url} href={file.url} target="_blank" rel="noreferrer">
                          {file.title} · {file.publisher}{file.role === "resources" && " (view only)"} ↗
                        </a>
                      ))}
                    </details>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
      <div className="library-actions">
        {websites.length > 0 && <a href="http://127.0.0.1:15421/" target="_blank" rel="noreferrer">Browse websites ↗</a>}
        <button type="button" disabled={loading || !!error || !available.length} onClick={() => onChange(available)}>Select all</button>
        <button type="button" disabled={!selected.length} onClick={() => onChange([])}>Clear</button>
        {onRetry && <button type="button" className="retry-submit" disabled={loading || !!error || !!missing.length || !selected.length}
          onClick={onRetry}>Search and retry</button>}
      </div>
      </>}
    </section>
  );
}
