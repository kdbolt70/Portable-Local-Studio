import "../styles/readerChat.css";
import {useEffect,useRef,useState} from "react";
import {ArrowUp, Copy, Square, X} from "lucide-react";
import {collectPages} from "../services/readerChat";
import {expandCitations} from "../services/answerSource";

function Answer({turn,jump}) {
  const [copy,setCopy]=useState("Copy");
  const parts=expandCitations(turn.answer).split(/\[(\d+)\]/g);
  const cited=parts.filter((part,i)=>i%2 && turn.sources[Number(part)-1]);
  return <article>
    <small>{turn.page ? "Page "+turn.page : "Entire document"}</small>
    <p className="reader-question">{turn.question}</p>
    <p>{parts.map((part,i)=>{
      if (!(i%2)) return part;
      const source=turn.sources[Number(part)-1];
      return source ? <button className="page-link" key={i} title={turn.passages[part-1].text}
        onClick={()=>jump(source.page)}>p. {source.page}</button> : <small key={i}>[unverified reference]</small>;
    })}</p>
    {!cited.length && <small>No verified citation. Check the excerpts before relying on this answer.</small>}
    {turn.incomplete && <small>Answer cut short. Try a narrower question.</small>}
    {turn.note && <small>{turn.note}</small>}
    <details>
      <summary>Excerpts sent ({turn.passages.length})</summary>
      {turn.passages.map(({page,text},i)=><div key={i}>
        <button className="page-link" onClick={()=>jump(page)}>[{i+1}] Page {page}</button>
        <p>{text}</p>
      </div>)}
    </details>
    <button onClick={async()=>{
      try {
        await navigator.clipboard.writeText(turn.answer+"\n\n"+turn.sources.map(s=>"["+s.index+"] "+s.title).join("\n"));
        setCopy("Copied");
      } catch { setCopy("Copy failed"); }
    }}><Copy size={14}/>{copy}</button>
  </article>;
}

export default function ReaderChat({source,chat,pdf,cache,current,go,visible,hide}) {
  const [scope,setScope]=useState("all");
  const [turns,setTurns]=useState([]);
  const [draft,setDraft]=useState("");
  const [error,setError]=useState("");
  const [pending,setPending]=useState("");
  const [width,setWidth]=useState(390);
  const job=useRef(null), input=useRef(null), log=useRef(null);
  useEffect(()=>()=>job.current?.abort(),[]);
  useEffect(()=>{ if (visible) input.current?.focus(); },[visible]);
  useEffect(()=>{
    const node=log.current;
    if (visible) node.scrollTop=node.scrollHeight;
  },[turns,pending,error,visible]);

  async function send(event) {
    event.preventDefault();
    const question=draft.trim();
    if (!question || !current || job.current || chat.busy || chat.disabled) return;
    const controller=job.current=new AbortController();
    const signal=controller.signal;
    const page=scope==="page" ? current : null;
    const previous=turns.at(-1)?.page===page ? turns.at(-1) : undefined;
    setError("");
    setPending("Reading PDF…");
    try {
      const pages=await collectPages({pdf,cache,page,question,previous,signal,progress:setPending});
      signal.throwIfAborted();
      setPending("Waiting for Pepper…");
      const turn=await chat.ask({source,question,previous,pages,signal,update:text=>setPending(text || "Thinking…")});
      signal.throwIfAborted();
      if (turn) {
        setTurns(items=>[...items,{...turn,page}]);
        setDraft("");
      }
    } catch (err) {
      setError(signal.aborted ? "Stopped. Your question is still here." : err.message);
    } finally {
      job.current=null;
      setPending("");
    }
  }
  function jump(number) {
    go(number);
    if (window.matchMedia("(max-width: 760px)").matches) hide();
  }
  function resize(value) {
    setWidth(Math.max(320,Math.min(window.innerWidth*.52,value)));
  }

  return <aside hidden={!visible} className="reader-chat" aria-label="Ask Pepper" style={{width}}>
    <div className="reader-grip" role="separator" aria-label="Resize chat" aria-orientation="vertical" tabIndex={0}
      aria-valuenow={width} aria-valuemin={320} aria-valuemax={Math.max(width,Math.floor(window.innerWidth*.52))}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth-e.clientX);}}
      onKeyDown={e=>{
        if (e.key==="ArrowLeft") resize(width+24);
        if (e.key==="ArrowRight") resize(width-24);
      }}/>
    <div className="reader-line">
      <strong>Ask Pepper</strong>
      <button disabled={!!pending || (!turns.length && !draft && !error)}
        onClick={()=>{setTurns([]);setDraft("");setError("");input.current.focus();}}>Clear</button>
      <button aria-label="Hide chat" onClick={hide}><X size={18}/></button>
    </div>
    <select aria-label="PDF context" value={scope} disabled={!!pending} onChange={e=>setScope(e.target.value)}>
      <option value="all">Entire document</option>
      <option value="page">Current page · {current}</option>
    </select>
    <div className="reader-thread" ref={log}>
      <small>Only text from this PDF. Closing the PDF clears this chat.</small>
      {turns.map((turn,i)=><Answer key={i} turn={turn} jump={jump}/>)}
      {pending && <p>{pending}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    {!!turns.length && <details className="reader-transfer">
      <summary>Open in Chat</summary>
      <small>Save these answers and questions in Chat and close the PDF. Future questions use regular chat sources.</small>
      <button disabled={!!pending || chat.busy} onClick={()=>chat.open(source,turns)}>Save and continue</button>
    </details>}
    {chat.status}
    <div className="reader-composer">
      <textarea ref={input} aria-label="Ask about this PDF" placeholder="Ask about this PDF…" rows={2}
        value={draft} readOnly={!!pending} maxLength={2000} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{if (e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send(e);}}/>
      <div className="reader-line">
        {chat.picker}
        {pending ? <button type="button" aria-label="Stop answer" disabled={chat.loading}
          onClick={()=>job.current?.abort()}><Square size={16}/></button> :
          <button type="button" onClick={send} aria-label="Send question" disabled={!draft.trim() || !current || chat.busy || chat.disabled}>
            <ArrowUp size={18}/></button>}
      </div>
    </div>
  </aside>;
}
