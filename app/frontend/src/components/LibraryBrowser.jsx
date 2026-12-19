import { PersonalDialog, importDocuments, retryCleanup } from "./PersonalDialog";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, ExternalLink, FolderOpen, Globe, RefreshCw, Search, X } from "lucide-react";
import { SourceRow } from "./Launcher";
import { useLibraryNavigation, useLibraryProvider } from "./useLibrary";
import { askScopes, referenceLabel, statusLabel, categories, categoryOf, count, highlightTerms, librarySource, ordered, plainQuery, searchRows, siteDetails } from "../services/library";
import "../styles/library.css";
import DiscoveryControls from "./DiscoveryControls";
import { openSource } from "../services/reader";
import { bookmark, matchesFilters, restoreSaved } from "../services/discovery";

import {saveBookmarks} from "../services/pdfBookmarks";
const savedKey = "pepper.savedSources";
function readSaved() {
  try {
    const rows = JSON.parse(localStorage.getItem(savedKey));
    return Array.isArray(rows) ? rows.filter(r=>typeof r?.library==="string" && typeof r.url==="string") : [];
  } catch { return []; }
}

function Highlight({ text, pattern }) {
  if (!text || !pattern) return text;
  return text.split(pattern).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part);
}

function GroupRow({ book, pattern, enter }) {
  const site = categoryOf(book) === "websites";
  const Icon = site ? Globe : FolderOpen;
  return <button className="source-row library-group-row" onClick={() => enter(book)}>
    <Icon aria-hidden="true" />
    <span>
      <strong><Highlight text={book.title} pattern={pattern} /></strong>
      {book.description && <small>{book.description}</small>}
      {site && <small>{siteDetails(book)}</small>}
    </span>
    {!site && <span className="library-count">{count(book.files.length, "document")}</span>}
    <ChevronRight aria-hidden="true" />
  </button>;
}

function AskPepper({source,group,open,ask}) {
  const id=useId();
  const trigger=useRef(null);
  const menu=useRef(null);
  const [expanded,setExpanded]=useState(false);
  const scopes=askScopes(source,group);
  useEffect(()=>{
    if (!expanded) return;
    const popup=menu.current;
    if (!popup) return;
    function dismiss(event) {
      if (event.target!==popup && popup.isConnected && popup.matches(":popover-open")) popup.hidePopover();
    }
    document.addEventListener("scroll",dismiss,true);
    window.addEventListener("resize",dismiss);
    return ()=>{
      document.removeEventListener("scroll",dismiss,true);
      window.removeEventListener("resize",dismiss);
    };
  },[expanded]);
  function choose(kind) {
    menu.current?.hidePopover();
    if (kind==="article") return open(source,true);
    if (kind==="pdf") return open({...source,ask:true,matchedText:""},true);
    ask({library:group.id,title:source.title,scope:group.title,website:kind==="website",
      entireCollection:source.type==="pdf"});
  }
  function place(event) {
    if (event.newState!=="open") return;
    const rect=trigger.current.getBoundingClientRect();
    const above=window.innerHeight-rect.bottom<180 && rect.top>window.innerHeight-rect.bottom;
    Object.assign(event.currentTarget.style,{
      left:Math.max(8,Math.min(rect.left,window.innerWidth-312))+"px",
      top:above ? "auto" : rect.bottom+4+"px",
      bottom:above ? window.innerHeight-rect.top+4+"px" : "auto",
      maxHeight:Math.max(0,(above ? rect.top : window.innerHeight-rect.bottom)-12)+"px"
    });
  }
  if (!scopes.length) return null;
  if (scopes.length===1) return <button title={scopes[0].detail}
    onClick={()=>choose(scopes[0].kind)}>Ask Pepper</button>;
  return <>
    <button ref={trigger} className="ask-trigger" popoverTarget={id}>
      Ask Pepper <ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div id={id} ref={menu} popover="auto" className="ask-scopes" role="group"
      aria-label={"Ask Pepper about "+source.title} onBeforeToggle={place}
      onToggle={event=>{
        const shown=event.currentTarget.matches(":popover-open");
        setExpanded(shown);
        if (shown) event.currentTarget.firstElementChild.focus({preventScroll:true});
      }}
      onKeyDown={event=>{
        if (event.key==="ArrowDown" || event.key==="ArrowUp") {
          event.preventDefault();
          const choices=event.currentTarget.children;
          (event.target===choices[0] ? choices[1] : choices[0]).focus();
        }
      }}>
      {scopes.map(({kind,label,detail})=><button key={kind} onClick={()=>choose(kind)}>
        {label}<small>{detail}</small>
      </button>)}
    </div>
  </>;
}

function Result({ manage, source, pattern, view, patch, open, saved, toggle, ask, group }) {
  const [find, setFind] = useState(null);
  const extra = source.passages?.slice(1) || [];
  return <div className="library-result">
    <SourceRow source={source} selected={view.selected === source.id} onOpen={open}
      processing={source.document?.status === "queued"}>
      <span>
        <strong>{referenceLabel(source) && referenceLabel(source) + " \u00b7 "}<Highlight text={source.title} pattern={pattern} /></strong>
        <small><Highlight text={source.detail} pattern={pattern} /></small>
        {source.excerpt && <span className="result-excerpt"><Highlight text={source.excerpt} pattern={pattern} /></span>}
      </span>
    </SourceRow>
    <div className="result-actions">
      <a href={source.location || source.url} target="_blank" rel="noreferrer" onClick={event=>openSource(event,source,open)}>Open</a>
      <button aria-pressed={saved} onClick={()=>toggle(source)}>{saved ? "Saved" : "Save"}</button>
      {["pdf","article"].includes(source.type) &&
        <button aria-expanded={find!==null} onClick={()=>setFind(find===null ? "" : null)}>Find in {source.type === "pdf" ? "PDF" : "article"}</button>}
      <AskPepper {...{source,group,open,ask}}/>
      {source.document && <>
        <button aria-label={"Rename " + source.title} onClick={() => manage(source.document,"rename")}>Rename</button>
        <button aria-label={"Details for " + source.title} onClick={() => manage(source.document)}>Details</button>
      </>}
    </div>
    {find!==null && <form className="find-original" onSubmit={event=>{
      event.preventDefault();
      if (!find.trim()) return;
      const suffix = source.type === "pdf" ? "#search=" : "#:~:text=";
      const location=source.url.split("#")[0]+suffix+encodeURIComponent(find.trim());
      if (source.type==="pdf") open({ ...source, matchedText:find.trim(), location },true);
      else {
        window.open(location, "_blank", "noopener,noreferrer");
        open(source);
      }
    }}>
      <input autoFocus type="search" maxLength={500} value={find} onChange={e=>setFind(e.target.value)}
        aria-label={"Find text in "+source.title} placeholder={source.type==="pdf" ? "Find text in PDF" : "Find text in original"} />
      <button disabled={!find.trim()}>Open &amp; find {source.type==="pdf" ? <Search size={14}/> : <ExternalLink size={14}/>}</button>
    </form>}
    {extra.length > 0 && <details open={!!view.expanded[source.id]} onToggle={event => {
      const expanded = event.currentTarget.open;
      if (expanded !== !!view.expanded[source.id]) patch({ expanded: { ...view.expanded, [source.id]: expanded } });
    }}>
      <summary>{count(extra.length, "additional passage")}</summary>
      {extra.map(({ excerpt }, i) => <p key={i}><Highlight text={excerpt} pattern={pattern} /></p>)}
    </details>}
  </div>;
}

function Section({ title, items, preview, viewAll, more, view, patch, render }) {
  if (!items.length && !more) return null;
  const limit = preview ? 3 : view.limits[title] || 16;
  return <section className="library-section">
    <header>
      <h2>{title} <span>{items.length}{more && "+"}</span></h2>
      {preview && items.length > limit &&
        <button onClick={viewAll} aria-label={"View all " + title.toLowerCase()}>View all <ArrowRight size={16} /></button>}
    </header>
    {items.length > 0 && <div className="source-list">{items.slice(0, limit).map(render)}</div>}
    {!preview && (items.length > limit || more) && <button className="show-more"
      onClick={() => {
        if (items.length <= limit) more();
        patch({ limits: { ...view.limits, [title]: limit + 16 } });
      }}>Show more {title.toLowerCase()}</button>}
  </section>;
}

export default function LibraryBrowser({ visible, lookup, onOpen, ask, historyControls, onRename }) {
  const [saved, setSaved] = useState(readSaved);
  const [saveError, setSaveError] = useState(false);
  function updateSaved(next) {
    try {
      localStorage.setItem(savedKey, JSON.stringify(next));
      setSaved(next);
      setSaveError(false);
    } catch { setSaveError(true); }
  }
  function toggle(source) {
    const rest = saved.filter(r=>r.url!==source.url);
    updateSaved(rest.length===saved.length ? [bookmark(source),...rest] : rest);
  }
  const [revision, setRevision] = useState(0);
  const input = useRef(null);
  const { view, patch, navigate, submit, save, scroll, onScroll } = useLibraryNavigation(lookup, visible);
  const { category, book, query, draft, order } = view;
  const [personalRevision, setPersonalRevision] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [progress, setProgress] = useState(null);
  const [filter, setFilter] = useState("");
  const mine = useLibraryProvider("personal", visible, revision + ":" + personalRevision, view);
  const refresh = (op, id, doc) => {
    if (op === "rename") onRename(doc);
    setPersonalRevision(n => n + 1);
    if (op === "removeGroup") navigate({ category: "curated" });
    if (op === "create") navigate({ category: "curated", book: id });
    if (op === "delete") {
      updateSaved(saved.filter(r=>r.url!==doc.url));
      if (!saveBookmarks(doc.url,{marks:new Map()})) setSaveError(true);
      window.dispatchEvent(new CustomEvent("personal-removed", { detail: doc.url }));
    }
  };
  useEffect(() => { setFilter(""); }, [book, category]);
  const docs = useLibraryProvider("soma", visible, revision, view);
  const sites = useLibraryProvider("kiwix", visible, revision, view);
  const pattern = useMemo(() => highlightTerms(query), [query]);
  const onlySites = category === "websites";
  const showSites = category === "all" || onlySites;
  const books = useMemo(()=>[...mine.books, ...docs.books, ...sites.books], [mine.books,docs.books,sites.books]);
  const byId = useMemo(()=>new Map(books.map(item=>[item.id,item])),[books]);
  const current = byId.get(book);
  const own = current?.provider === "personal";
  const showCurated = !onlySites && category !== "personal" && !own;
  const available = Object.keys(categories);
  const filtering = Object.values(view.filters).some(Boolean);
  const preview = category === "all" && !query && !filtering && !view.saved;
  const warnings = [...(!onlySites ? mine.warnings : []), ...(showCurated ? docs.warnings : []), ...(showSites ? sites.warnings : [])];
  const browseOnly = showSites && sites.books.some(item => !item.searchable);
  const partial = warnings.length > 0 || (query && browseOnly && book) || sites.more;
  const loading = (!onlySites && mine.busy) || (showCurated && docs.busy) || (showSites && sites.busy);

  const rows = useMemo(() => {
    if (view.saved) {
      const needle = plainQuery(query).toLowerCase();
      const matches = restoreSaved(saved,books).filter(s=>!needle ||
        [s.title,s.document?.filename,s.detail].join(" ").toLowerCase().includes(needle));
      return [["Saved",ordered(matches,order)]];
    }
    const personal = mine.books.filter(b => b.type === "collection");
    const matches = source => !filter || (filter === "loose" ? !source.document.groups.length :
      filter.startsWith("ext:") ? source.document.ext === filter.slice(4) : source.document.status === filter);
    if (query) {
      const ownRows = searchRows(mine.books, mine.sources, query, order, book);
      const documents = searchRows(docs.books, docs.sources, query, order, book);
      const websites = searchRows(sites.books, sites.sources, query, order, book);
      return [
        ["My collections", ownRows.groups, "curated"],
        ["My documents", ownRows.sources.filter(matches), "personal"],
        ["Included with Pepper", documents.groups, "curated"],
        ["Documents", documents.sources],
        ["Offline websites", websites.groups, "websites"],
        ["Articles", websites.sources],
      ];
    }
    const groups = docs.books.filter(item => categoryOf(item) === "curated");
    const files = docs.books.filter(item => filtering || book || categoryOf(item) === "personal")
      .flatMap(item => item.files.map(file => librarySource(item, file)));
    return [
      ["My documents", ordered(mine.books.filter(b => book || b.type === "personal")
        .flatMap(b => b.files.map(f => librarySource(b, f))).filter(matches), order), "personal"],
      ["My collections", book ? [] : ordered(personal, order), "curated"],
      ["Documents", ordered(files, order)],
      ["Included with Pepper", book ? [] : ordered(groups, order), "curated"],
      ["Offline websites", book ? [] : ordered([...sites.books], order), "websites"],
    ];
  }, [query, book, order, mine.books, mine.sources, filter, docs.books, sites.books, docs.sources, sites.sources,
    filtering, saved, view.saved, books]);
  const sections = useMemo(()=>!filtering ? rows : rows.map(([title,items,target])=>[title,items.filter(item=>{
    const group = item.url ? byId.get(item.library) : item;
    if (!group) return false;
    if (item.url) return matchesFilters(group,group.files?.find(f=>f.url===item.url),view.filters);
    return group.files?.length ? group.files.some(file=>matchesFilters(group,file,view.filters)) :
      matchesFilters(group,null,view.filters);
  }),target]), [filtering, rows, view.filters, byId]);

  function enter(item) {
    navigate({ category: categoryOf(item), book: item.id, parent: save() });
  }
  function choose(next) {
    if (query) submit(query, { category: next, book: null });
    else navigate({ category: next });
  }
  function open(source, read) {
    patch({ selected: source.id });
    onOpen({ ...source, origin: { category, book, query, order, top: scroll.current.scrollTop,
      limits: view.limits, expanded: view.expanded, selected: source.id } }, read);
  }

  const scope = view.saved ? "Saved titles" : current?.title || categories[category];
  const empty = !sections.some(([, items]) => items.length);
  const siteHome = current && onlySites && librarySource(current);
  return <section hidden={!visible} ref={scroll} onScroll={onScroll} aria-label="Library" className="launcher-scroll discovery">
    {dialog && <PersonalDialog initial={dialog} catalog={mine.catalog} close={() => setDialog(null)} refresh={refresh}
      complete={(items, groups, policy, names) => {
        if (!own) navigate({ category: "personal" });
        importDocuments(items, groups, policy, setProgress, refresh, names);
      }} />}
    <div className="library-browser" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (mine.all.length && !progress?.busy && e.dataTransfer.files.length)
        setDialog({ mode: "review", items: Array.from(e.dataTransfer.files), book: own && book });
    }}>
      <header>
        <h1>Library</h1>
        <button className="personal-primary" disabled={!mine.all.length || progress?.busy}
          onClick={() => setDialog({ mode: "menu", book: own && book })}>+ Add content</button>
        <button title="Refresh Library" aria-label="Refresh Library" onClick={() => setRevision(n => n + 1)}>
          <RefreshCw size={18} />
        </button>
      </header>
      {book && <nav className="library-path" aria-label="Library path">
        <button onClick={() => navigate({})}>Library</button><ChevronRight size={14} />
        <button onClick={() => navigate({ category })}>{categories[category]}</button>
        <ChevronRight size={14} /><span aria-current="page">{current?.title || "Selected source"}</span>
      </nav>}
      {book && current && <section className="library-focus">
        <h2>{current.title}</h2>
        {own && <button className="personal-link" onClick={() => setDialog({ mode: "edit", group: current })}>Manage collection</button>}
        {current.description && <p>{current.description}</p>}
        {siteHome && <p>{siteDetails(current)}</p>}
        {siteHome && <>
          <a href={siteHome.url} target="_blank" rel="noreferrer" onClick={() => open(siteHome)}>
            Open offline website <ExternalLink size={15} /></a>
          <button className="personal-link" aria-pressed={saved.some(s=>s.url===siteHome.url)}
            onClick={()=>toggle(siteHome)}>{saved.some(s=>s.url===siteHome.url) ? "Saved" : "Save website"}</button>
        </>}
      </section>}
      <form role="search" onSubmit={event => { event.preventDefault(); submit(draft); }}>
        <Search size={18} />
        <input type="search" autoComplete="off" title="Use quotes to search for a phrase" ref={input} value={draft} aria-label="Search Library" maxLength={500}
          placeholder={view.saved ? "Search saved titles…" : category === "all" ? "Search your library…" : "Search " + scope + "…"}
          onChange={event => query && !event.target.value ? submit("") : patch({ draft: event.target.value })} />
        {(draft || query) && <button type="button" className="clear-search" aria-label="Clear search" onClick={() => {
          if (query) submit(""); else patch({ draft: "" });
          input.current.focus();
        }}><X size={17} /> Clear</button>}
        <button className="lookup-submit" aria-label="Search local sources"><ArrowRight size={19} /></button>
      </form>
      <div className="library-controls">
        {!book ? <nav className="library-filters" aria-label="Library categories">
          {available.map(id => <button key={id} aria-pressed={!view.saved && category === id} onClick={() => choose(id)}>
            {!view.saved && category === id && <Check size={14} />}{categories[id]}
          </button>)}
        </nav> : <button onClick={() => navigate(view.parent || view.browse?.parent || { category })}>
          <ArrowLeft size={16} /> Back
        </button>}
        {(category === "personal" || own) && <label>Filter
          <select value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All documents</option><option value="loose">Unorganized</option>
            {Object.entries(statusLabel).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
            {[...new Set(mine.books.flatMap(b => b.files.map(f => f.ext)))].sort().map(ext =>
              <option key={ext} value={"ext:" + ext}>{ext.toUpperCase()}</option>)}
          </select></label>}
        {(!siteHome || query) && <label>Sort
          <select aria-label="Sort results" value={order} onChange={e => patch({ order: e.target.value })}>
            {query && <option value="relevance">Relevance</option>}
            <option value="name">Name A–Z</option><option value="desc">Name Z–A</option>
          </select>
        </label>}
      </div>
      <DiscoveryControls {...{books,view,patch,navigate,historyControls}} savedCount={saved.length} />
      {saveError && <p role="alert">Unable to update saved sources. Check local storage.</p>}
      {view.saved && <p className="library-message">Saved on this browser. Only available sources appear here.
        {!!saved.length && <button onClick={()=>{ if (window.confirm("Remove all saved sources from this browser?")) updateSaved([]); }}>Clear saved</button>}</p>}
      {query && <div className="library-summary">
        <span>Results for <strong>“{plainQuery(query)}”</strong> in {scope}</span>
        {(view.saved || filtering || category !== "all") && <button onClick={() => choose("all")}>Search entire Library <ArrowRight size={15} /></button>}
      </div>}
      {category === "curated" && !book && !query && <div className="personal-notice">
        {mine.all.length === 1 && <p>Create a collection to organize related documents and use them together in conversations.</p>}
        <button disabled={!mine.all.length} onClick={() => setDialog({ mode: "create" })}>+ Create collection</button>
      </div>}
      {progress && <div className="personal-notice">
        <strong role="status">{progress.label}</strong>
        {!progress.busy && <button onClick={() => setProgress(null)}>Dismiss</button>}
        {!!progress.messages.length && <details><summary>Import details ({progress.messages.length})</summary>
          {progress.messages.map((m,i) => <p key={i}>{m}</p>)}</details>}
      </div>}
      {mine.catalog.cleanup?.map(d => <p key={d.id} className="library-warning">Removal incomplete for {d.filename}.
        <button onClick={() => retryCleanup(d.id).then(() => refresh()).catch(err => setProgress({ label: err.message, messages: [] }))}>Retry cleanup</button></p>)}
      <div role="status">
        {loading && <p className="library-message">{query ? "Searching" : "Loading"} {(docs.busy && showCurated || mine.busy) && !onlySites ?
          (sites.busy && showSites ? "your library" : "documents") : "offline websites"}…</p>}
        {[...new Set(warnings)].map(warning => <p key={warning} className="library-warning">{warning}</p>)}
        {query && browseOnly && <p className="library-message">{book ?
          "This website supports browsing only. Open it to explore the articles." :
          "Browse-only websites can be found by name. Their articles are outside this search."}</p>}
        {warnings.length > 0 && <button onClick={() => setRevision(n => n + 1)}>Refresh sources</button>}
        {!loading && empty && !partial && <p className="library-message">{book && !current ? "This source is unavailable. Refresh Library." :
          filtering ? "No results match these filters." : view.saved ? "No saved sources match this view." :
          query ? "No matches in the searchable sources. Try fewer words or a different scope." :
          siteHome ? current.searchable ? "Search this website above or open it to browse its articles." : "Open this website to browse it. Text search is unavailable." :
          filter ? "No documents match this filter." : category === "personal" ? "Add files or drop them here to start your personal library." :
          book ? "This collection has no documents." : category === "all" ? "Your Library is empty." : "No sources in this category."}</p>}
      </div>
      {sections.map(([title, items, target]) =>
        <Section key={title} title={title} items={items} preview={preview} viewAll={() => choose(target)}
          more={title === "Articles" && sites.more} view={view} patch={patch}
          render={item => item.url ? <Result manage={(doc, mode="detail") => setDialog({ mode, doc })} key={item.id}
            {...{ view, patch, pattern, open, toggle, ask }} saved={saved.some(s=>s.url===item.url)} group={byId.get(item.library)} source={item} /> :
            <GroupRow key={item.id} book={item} pattern={pattern} enter={enter} />} />)}
    </div>
  </section>;
}
