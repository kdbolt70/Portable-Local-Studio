import { useEffect, useState } from "react";
import { referenceLabel, categoryOf, featuredSources, homeDetail, homePrompts } from "../services/library";
import { House, Droplets, Zap, Refrigerator, ClipboardList, Globe, FolderOpen, ArrowRight, ArrowUp, FileText, Library, LoaderCircle, MessageSquareText, Search } from "lucide-react";
import { brand } from "../branding";
import { features } from "../features";
import { chatTitle } from "./Sidebar";

export function SourceRow({ source, onOpen, selected, children, processing = false }) {
  const Icon = processing ? LoaderCircle : ["soma", "personal"].includes(source.provider) ? FileText : Library;
  return <a className="source-row" href={source.location || source.url} target="_blank" rel="noreferrer"
    aria-current={selected || undefined} onClick={() => onOpen(source)}>
    <Icon aria-hidden="true" />
    {children || <span>{referenceLabel(source) && <strong>{referenceLabel(source)} &middot; </strong>}
      {source.title}<small>{source.excerpt || source.detail}</small></span>}
    <ArrowRight aria-label="Open original in new tab" />
  </a>;
}

function LibraryLink({ openLibrary, children }) {
  return <a href="#/library" onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openLibrary("");
  }}>{children}</a>;
}

const topicIcons = new Map([
  ["soma:disaster-recovery", House], ["soma:emergency-water-hygiene", Droplets],
  ["soma:power-outages", Zap], ["soma:emergency-food-safety", Refrigerator],
  ["soma:household-emergency-planning", ClipboardList],
]);

function Discovery({ openLibrary, search, suggest }) {
  const [catalog, setCatalog] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/library/home", { signal: controller.signal, cache: "no-store" })
      .then(response => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then(({ libraries, partial }) => setCatalog({ cards: featuredSources(libraries), partial }))
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ cards: [], partial: true });
      });
    return () => controller.abort();
  }, []);
  const cards = catalog?.cards || [];
  return <>
    <section className="home-discovery" aria-labelledby="explore-title">
      <header>
        <h2 id="explore-title">Explore your library</h2>
        <LibraryLink openLibrary={openLibrary}>{catalog && !cards.length ? "Open Library" : "View all"} <ArrowRight size={15} aria-hidden="true" /></LibraryLink>
      </header>
      {cards.length > 0 && <div className="home-cards">
        {cards.map(book => {
          const category = categoryOf(book);
          const Icon = category === "websites" ? Globe : category === "personal" ? FileText : topicIcons.get(book.id) || FolderOpen;
          const detail = homeDetail(book);
          return <button type="button" key={book.id} onClick={() => openLibrary("", { category, book: category === "personal" ? null : book.id })}>
            <Icon size={19} aria-hidden="true" />
            <strong>{book.title}</strong>
            <small title={detail}>{detail}</small>
          </button>;
        })}
      </div>}
      {(!cards.length || catalog.partial) && <p role="status">{!catalog ? "Loading your library…" :
        cards.length ? "Some sources couldn’t be loaded." : catalog.partial ? "Your library couldn’t be loaded." :
        "Your library is ready for documents."}</p>}
    </section>
    {!search && <section className="home-prompts" aria-labelledby="prompts-title">
      <h2 id="prompts-title">Try asking Pepper</h2>
      <div>{homePrompts(cards).map(question =>
        <button key={question} type="button" disabled={!suggest} onClick={() => suggest(question)}>{question}</button>
      )}</div>
    </section>}
  </>;
}

export default function Launcher({ suggest, composer, search, setSearch, draft, setDraft, openLibrary,
  conversations, resume, recentSources, rememberSource, dictating }) {
  const recent = features.homeRecents
    ? [...recentSources, ...conversations.filter(chat => chat.messages?.length)]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 5)
    : [];
  return <div className="launcher-scroll">
    <div className="launcher">
      <h1>What would you like to do?</h1>
      <p className="home-intro">Ask questions, search your library, or read original sources. All offline.</p>
      <div className="mode-picker" role="group" aria-label="Home mode">
        <button type="button" aria-pressed={!search} onClick={() => setSearch(false)}>
          <MessageSquareText size={17} />{brand.ask}
        </button>
        <button type="button" disabled={dictating} aria-pressed={search} onClick={() => setSearch(true)}>
          <Search size={17} />Search Library
        </button>
        <LibraryLink openLibrary={openLibrary}><Library size={17} aria-hidden="true" />Browse Library</LibraryLink>
      </div>
      <p className="home-description">{search ? "Find articles, books, and documents without using AI." :
        "Ask a question or choose how to use your offline library."}</p>
      {search ? <form role="search" className="chat-composer-inner launcher-search"
        onSubmit={e => { e.preventDefault(); if (draft.trim()) openLibrary(draft.trim()); }}>
        <input autoFocus type="search" aria-label="Search Library" maxLength={500}
          placeholder="Search filenames and indexed text" value={draft} onChange={e => setDraft(e.target.value)} />
        <div><span>Local sources only</span>
          <button className="lookup-submit" disabled={!draft.trim()} aria-label="Search local sources"><ArrowUp size={19} /></button>
        </div>
      </form> : composer}
      <Discovery openLibrary={openLibrary} search={search} suggest={suggest} />
      {recent.length > 0 && <section>
        <h2>Continue where you left off</h2>
        <div className="source-list">
          {recent.map(item => item.url
            ? <SourceRow key={item.url} source={item} onOpen={rememberSource} />
            : <button type="button" className="source-row" title={chatTitle(item)} key={item.id} onClick={() => resume(item.id)}>
              <MessageSquareText aria-hidden="true" />
              <span>{chatTitle(item)}<small>Chat</small></span>
              <ArrowRight aria-hidden="true" />
            </button>)}
        </div>
      </section>}
    </div>
  </div>;
}
