import React, { useEffect, useState } from "react";
import { Library, RefreshCw, X } from "lucide-react";

export default function LibraryPicker({ selected, onChange, onClose }) {
  const [books, setBooks] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch("/api/library", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load the library.");
        setBooks(data.libraries);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [revision]);

  // Select all must exclude archives that can be browsed but lack a full-text index.
  const available = books.filter(book => book.searchable).map(book => book.id);
  const missing = selected.some(id => !available.includes(id));
  return (
    <section className="library-panel" aria-label="Offline library" onKeyDown={e => {
      if (e.key === "Escape") onClose();
    }}>
      <div className="library-heading">
        <Library size={16} />
        <strong>Offline library</strong>
        <button type="button" disabled={loading} onClick={() => setRevision(n => n + 1)} aria-label="Refresh library">
          <RefreshCw size={15} />
        </button>
        <button type="button" aria-label="Close library" onClick={onClose}><X size={17} /></button>
      </div>
      {loading ? <span role="status">Looking for collections…</span> : error ? <span role="alert">{error}</span> : (
        <>
          {!books.length && <span>No collections found. Add an archive and refresh.</span>}
          {missing && <span role="alert">A selected collection is unavailable. Clear the selection and choose again.</span>}
          <div className="library-options">
            {books.map(book => (
              <label key={book.id} title={book.id}>
                <input type="checkbox" disabled={!book.searchable} checked={selected.includes(book.id)}
                  onChange={e => onChange(e.target.checked
                    ? [...selected, book.id] : selected.filter(id => id !== book.id))} />
                {book.title}{!book.searchable && " (browse only)"}
              </label>
            ))}
          </div>
        </>
      )}
      <div className="library-actions">
        <a href="http://127.0.0.1:15421/" target="_blank" rel="noreferrer">Browse library ↗</a>
        <button type="button" disabled={loading || !!error || !available.length} onClick={() => onChange(available)}>Select all</button>
        <button type="button" disabled={!selected.length} onClick={() => onChange([])}>Clear</button>
      </div>
    </section>
  );
}
