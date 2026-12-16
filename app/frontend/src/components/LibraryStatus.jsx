import React, { useEffect, useRef, useState } from "react";
import { Library, RefreshCw, X } from "lucide-react";

const names = { standby: "Standby", starting: "Starting", ready: "Ready", limited: "Limited", unavailable: "Unavailable", empty: "None enabled" };

export default function LibraryStatus({ openLibrary }) {
  const dialog = useRef(null);
  const [health, setHealth] = useState(null);
  const [checking, setChecking] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false, retry, attempts = 0;
    async function check() {
      if (pending || document.hidden || controller.signal.aborted) return;
      clearTimeout(retry);
      pending = true;
      setChecking(true);
      try {
        const response = await fetch("/api/readiness", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!data.studio || !data.ai || !data.library || !names[data.state]) throw Error();
        setHealth(data);
        if ((data.library.state !== "ready" || data.ai.state === "starting") && attempts++ < 2) {
          retry = setTimeout(check, 4000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setHealth({ state: "unavailable" });
          if (attempts++ < 2) retry = setTimeout(check, 4000);
        }
      } finally {
        pending = false;
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    check();
    const timer = setInterval(check, 120000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      clearTimeout(retry);
      controller.abort();
      document.removeEventListener("visibilitychange", check);
    };
  }, [revision]);

  const { studio, ai, library, state } = health || {};
  const { sites, collections, documents } = library || {};
  const rows = [
    ["Studio", studio, studio?.detail, "Interface"],
    ["Local AI", ai, ai?.detail, "Chat"],
    ["Offline websites", sites, sites?.indexed != null &&
      `${sites.indexed} searchable · ${sites.browse} browse only`, "Kiwix"],
    ["Knowledge collections", collections, collections?.count != null &&
      `${collections.count} collections · ${collections.indexed} indexed PDFs`, "SOMA"],
    ["My documents", documents, documents?.eligible != null &&
      [`${documents.eligible} available to AI`, documents.pending && `${documents.pending} processing`,
        documents.failed && `${documents.failed} need attention`].filter(Boolean).join(" · "), "Personal catalog"],
  ];
  return <>
    <button type="button" className="library-health" data-state={state} aria-haspopup="dialog"
      onClick={() => { dialog.current.showModal(); refresh(); }}>
      <Library size={15} aria-hidden="true" />
      <span>Services {health ? names[state].toLowerCase() : "checking…"}</span>
    </button>
    <dialog ref={dialog} className="library-dialog" aria-label="Pepper service status">
      <header><strong>Pepper service status</strong>
        <button type="button" aria-label="Close status" onClick={() => dialog.current.close()}><X size={18} /></button>
      </header>
      <p role="status">{checking ? "Checking local services…" : library?.checkedAt
        ? "Checked at " + new Date(library.checkedAt).toLocaleTimeString() : "Could not check Pepper services. Refresh to try again."}</p>
      {sites && rows.map(([label, row, detail, service]) => (
        <div className="health-row" key={label}>
          <div><strong>{label}</strong><span data-state={row.state}>{names[row.state]}</span></div>
          <small>{service}{detail && " · " + detail}</small>
          {row.state === "unavailable" && row !== studio && row !== ai && <p>Check the drive{row !== documents && " and " + service}, then refresh.</p>}
          {row.warnings?.map((w,i) => <p key={i}>{w}</p>)}
          {row === sites && sites.failed?.length > 0 && <p>Search failed for {sites.failed.join(", ")}. Restart Kiwix and refresh.</p>}
        </div>
      ))}
      <p>Choose Sources in Chat to include references in a question.</p>
      <footer>
        <button type="button" disabled={checking} onClick={refresh}><RefreshCw size={14} />Refresh</button>
        <button type="button" onClick={() => {dialog.current.close(); openLibrary();}}>View Library</button>
      </footer>
    </dialog>
  </>;
}
