import { ArrowRight, ArrowUp, FileText, Library, LoaderCircle, MessageSquareText, Search } from "lucide-react";
import { brand } from "../branding";
import { features } from "../features";
import { chatTitle } from "./Sidebar";

export function SourceRow({ source, onOpen, selected, children, processing = false }) {
  const Icon = processing ? LoaderCircle : ["soma", "personal"].includes(source.provider) ? FileText : Library;
  return <a className="source-row" href={source.location || source.url} target="_blank" rel="noreferrer"
    aria-current={selected || undefined} onClick={() => onOpen(source)}>
    <Icon aria-hidden="true" />
    {children || <span>{source.title}<small>{source.excerpt || source.detail}</small></span>}
    <ArrowRight aria-label="Open original in new tab" />
  </a>;
}

export default function Launcher({ composer, search, setSearch, draft, setDraft, openLibrary,
  conversations, resume, recentSources, rememberSource, dictating }) {
  const recent = features.homeRecents
    ? [...recentSources, ...conversations.filter(chat => chat.messages?.length)]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 5)
    : [];
  return <div className="launcher-scroll">
    <div className="launcher">
      <h1>What would you like to do?</h1>
      <div className="mode-picker" role="group" aria-label="Home mode">
        <button type="button" aria-pressed={!search} onClick={() => setSearch(false)}>
          <MessageSquareText size={17} />{brand.ask}
        </button>
        <button type="button" disabled={dictating} aria-pressed={search} onClick={() => setSearch(true)}>
          <Search size={17} />Search Library
        </button>
      </div>
      {search ? <form role="search" className="chat-composer-inner launcher-search"
        onSubmit={e => { e.preventDefault(); if (draft.trim()) openLibrary(draft.trim()); }}>
        <input autoFocus type="search" aria-label="Search Library" maxLength={500}
          placeholder="Search filenames and indexed text" value={draft} onChange={e => setDraft(e.target.value)} />
        <div><span>Local sources only</span>
          <button className="lookup-submit" disabled={!draft.trim()} aria-label="Search local sources"><ArrowUp size={19} /></button>
        </div>
      </form> : composer}
      <button type="button" className="browse-library" onClick={() => openLibrary("")}>
        <Library /><span>Browse Library<small>Read original sources</small></span>
      </button>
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
