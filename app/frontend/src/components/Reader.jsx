import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, Maximize, Minimize,
  Minus, Plus, RotateCw, Scan, MoveHorizontal, Download } from "lucide-react";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { referenceLabel } from "../services/library";
import { canAskPdf } from "../services/readerChat";
import ReaderChat from "./ReaderChat";
import {useBookmarks} from "./PdfBookmarks";
import { readerFormat, pageLayout, atOffset, rasterScale } from "../services/reader";
import "../styles/reader.css";
import { usePdfNavigation, PdfTools, PdfPanel } from "./PdfNavigation";
import { highlightPage } from "../services/pdfSearch";

function PdfPage({ doc, page, rotation, measure, matches, active, pending }) {
  const host = useRef(null);
  const [textLayer,setTextLayer] = useState(null);
  useLayoutEffect(()=>{
    if (!textLayer || !matches) return;
    const highlight=highlightPage(textLayer,matches,active?.index);
    if (active && pending.current===active && highlight.selected) {
      pending.current=null;
      // Center the passage without scrolling back into the preceding page.
      const surface=host.current.closest(".reader-surface");
      const bounds=surface.getBoundingClientRect();
      const hit=highlight.selected.getBoundingClientRect();
      const pageStart=host.current.getBoundingClientRect().top-bounds.top-16;
      const center=hit.top-bounds.top+(hit.height-bounds.height)/2;
      surface.scrollTop+=Math.max(pageStart,center);
      if (hit.left<bounds.left || hit.right>bounds.right)
        surface.scrollLeft+=hit.left-bounds.left-16;
    }
    return highlight.clear;
  },[textLayer,matches,active,pending]);
  const [status, setStatus] = useState("loading");
  const { number, scale } = page;
  useEffect(()=>{
    const root = host.current;
    let cancelled = false, render, layer, pdfPage;
    setStatus("loading");
    setTextLayer(null);
    async function draw() {
      pdfPage = await doc.pdf.getPage(number);
      if (cancelled) return;
      const base = pdfPage.getViewport({scale:1});
      measure(number, base.width, base.height);
      const viewport = pdfPage.getViewport({scale,rotation:(pdfPage.rotate+rotation)%360});
      const ratio = rasterScale(viewport.width,viewport.height,window.devicePixelRatio || 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1,Math.floor(viewport.width*ratio));
      canvas.height = Math.max(1,Math.floor(viewport.height*ratio));
      root.append(canvas);
      render = pdfPage.render({canvasContext:canvas.getContext("2d"),viewport,
        transform:[ratio,0,0,ratio,0,0]});
      await render.promise;
      if (cancelled) return;
      setStatus("ready");
      const container = document.createElement("div");
      container.className = "reader-text";
      container.style.setProperty("--scale-factor",scale);
      root.append(container);
      layer = new doc.engine.TextLayer({container,viewport,textContentSource:pdfPage.streamTextContent()});
      await layer.render();
      if (!cancelled) setTextLayer(layer);
    }
    draw().catch(()=>{
      if (!cancelled && !layer) setStatus("failed");
    });
    return ()=>{
      cancelled = true;
      render?.cancel();
      layer?.cancel();
      root.replaceChildren();
      pdfPage?.cleanup();
    };
  },[doc,number,scale,rotation,measure]);
  return <><div ref={host} className="reader-render" />
    {status==="loading" && <span className="reader-loading">Rendering page {number}…</span>}
    {status==="failed" && <p role="alert">Unable to display page {number}. Try opening the original.</p>}</>;
}

function Tool({ label, icon:Icon, ...props }) {
  return <button type="button" title={label} aria-label={label} {...props}><Icon size={18}/></button>;
}

function Viewport({ doc, title, term, fullscreen, toggleFullscreen, source, chat, asking, hide }) {
  const surface = useRef(null);
  const pan = useRef(null);
  const previous = useRef(null);
  const [size,setSize] = useState({width:0,height:0});
  const [top,setTop] = useState(0);
  const [rotation,setRotation] = useState(0);
  const [zoom,setZoom] = useState(doc.pdf ? "width" : "page");
  const [draft,setDraft] = useState(null);
  const [measured,setMeasured] = useState(()=>new Map([[1,doc.first]]));
  const measure = useCallback((number,width,height)=>{
    setMeasured(old=>old.has(number) ? old : new Map(old).set(number,{width,height}));
  },[]);
  useLayoutEffect(()=>{
    const element = surface.current;
    const resize = ()=>{
      const {clientWidth:width,clientHeight:height} = element;
      setSize(old=>old.width===width && old.height===height ? old : {width,height});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    element.focus({preventScroll:true});
    return ()=>observer.disconnect();
  },[]);
  const count = doc.pdf?.numPages || 1;
  const nav = usePdfNavigation(doc.pdf,term,surface,go);
  const layout = useMemo(()=>size.width && size.height ?
    pageLayout(count,measured,size.width,size.height,rotation,zoom) : null,
    [size,rotation,zoom,measured,count]);
  const pages = layout?.pages || [];
  const current = layout ? pages[atOffset(pages,top+17)] : null;
  // The first layout still points to page one until the saved jump is applied.
  const bookmarks=useBookmarks(doc.pdf && source.url,count,previous.current ? current?.number : null);
  // Preserve the visible page and relative position when estimates change or the window resizes.
  useLayoutEffect(()=>{
    if (!layout) return;
    const element = surface.current;
    const old = previous.current;
    if (old) {
      const page = old.pages[atOffset(old.pages,top+16)];
      const next = layout.pages[page.number-1];
      const offset = (top+16-page.top)/page.height;
      element.scrollTop = next.top-16+offset*next.height;
    } else if (bookmarks.resume) {
      element.scrollTop = pages[bookmarks.resume-1].top-16;
    }
    if (layout.width!==old?.width) element.scrollLeft = (layout.width-element.clientWidth)/2;
    setTop(element.scrollTop);
    previous.current = layout;
  },[layout]);
  const visible = layout ? pages.slice(atOffset(pages,top-250),atOffset(pages,top+size.height+250)+1) : [];
  function go(number) {
    setDraft(null);
    if (!Number.isInteger(number) || !current) return;
    surface.current.scrollTop = pages[Math.max(1,Math.min(count,number))-1].top-16;
    setTop(surface.current.scrollTop);
  }
  function adjust(factor) {
    setZoom(Math.min(6,Math.max(.1,current.scale*factor)));
  }
  function keyboard(e) {
    if (!current || e.target.tagName==="INPUT" || e.target.closest(".pdf-panel,.reader-chat") || e.metaKey || e.altKey || e.ctrlKey) return;
    const actions = {
      "+":()=>adjust(1.25), "=":()=>adjust(1.25), "-":()=>adjust(.8),
      PageDown:()=>go(current.number+1), PageUp:()=>go(current.number-1),
      Home:()=>go(1), End:()=>go(count)
    };
    if (Object.hasOwn(actions,e.key) && (doc.pdf || ["+","=","-"].includes(e.key))) {
      e.preventDefault();
      actions[e.key]();
    }
  }
  function startPan(event) {
    if (event.pointerType!=="mouse" || (event.button!==1 && (doc.pdf || event.button!==0))) return;
    const element = event.currentTarget;
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    pan.current = {x:event.clientX+element.scrollLeft,y:event.clientY+element.scrollTop};
  }
  function movePan(event) {
    if (!pan.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.currentTarget.scrollTo(pan.current.x-event.clientX,pan.current.y-event.clientY);
  }
  return <div className="reader-body" onKeyDown={keyboard}>
    {doc.pdf && <PdfTools nav={nav} count={count} bookmarks={bookmarks} current={current?.number}/>}
    <div className="reader-workspace">
    {doc.pdf && current && <PdfPanel nav={nav} pdf={doc.pdf} current={current.number} rotation={rotation} go={go} bookmarks={bookmarks}/>}
    <div ref={surface} className="reader-surface" role="region" aria-label="Reading area"
      onPointerDown={startPan} onPointerMove={movePan} onLostPointerCapture={()=>{pan.current=null;}}
      tabIndex={0} onScroll={event=>setTop(event.currentTarget.scrollTop)}>
      {layout && <div className="reader-stack" style={{height:count>1 ?
        Math.max(layout.height,pages.at(-1).top-16+size.height) : layout.height,width:layout.width,
        marginTop:count===1 ? Math.max(0,(size.height-layout.height)/2) : 0}}>
        {visible.map(page=><div key={page.number} className="reader-sheet" role="group"
          aria-label={doc.pdf ? "Page "+page.number : title}
          style={{top:page.top,left:(layout.width-page.width)/2,width:page.width,height:page.height}}>
          {doc.pdf ? <PdfPage {...{doc,page,rotation,measure}} matches={nav.results.pages.get(page.number)}
            active={nav.active?.number===page.number ? nav.active : null} pending={nav.pending}/> :
            <img src={doc.url} alt={title} draggable={false} style={{width:doc.first.width*page.scale,
              height:doc.first.height*page.scale,transform:"translate(-50%, -50%) rotate("+rotation+"deg)"}}/>}
        </div>)}
      </div>}
    </div>
    {doc.pdf && chat && <ReaderChat source={source} chat={chat} pdf={doc.pdf} cache={nav.cache}
      current={current?.number} go={go} visible={asking} hide={hide}/>}
    </div>
    {current && <div className="reader-bar" role="group" aria-label="Reader controls">
      {doc.pdf && <div>
        <Tool label="Previous page" icon={ChevronLeft} disabled={current.number===1} onClick={()=>go(current.number-1)}/>
        <input aria-label="Page number" inputMode="numeric" value={draft ?? current.number}
          onFocus={e=>e.target.select()} onChange={e=>setDraft(e.target.value.replace(/\D/g,""))}
          onBlur={()=>setDraft(null)} onKeyDown={e=>{
            if (e.key==="Enter" && draft) {go(Number(draft));surface.current.focus();}
            if (e.key==="Escape") {e.stopPropagation();e.preventDefault();setDraft(null);surface.current.focus();}
          }}/>
        <span> / {count}</span>
        <Tool label="Next page" icon={ChevronRight} disabled={current.number===count} onClick={()=>go(current.number+1)}/>
      </div>}
      <div>
        <Tool label="Zoom out" icon={Minus} disabled={current.scale<=.1} onClick={()=>adjust(.8)}/>
        <button type="button" aria-label="Actual size" title="Actual size" onClick={()=>setZoom(1)}>{Math.round(current.scale*100)}%</button>
        <Tool label="Zoom in" icon={Plus} disabled={current.scale>=6} onClick={()=>adjust(1.25)}/>
      </div>
      <div>
        <Tool label="Fit width" icon={MoveHorizontal} aria-pressed={zoom==="width"} onClick={()=>setZoom("width")}/>
        <Tool label="Fit page" icon={Scan} aria-pressed={zoom==="page"} onClick={()=>setZoom("page")}/>
        <Tool label="Rotate clockwise" icon={RotateCw} onClick={()=>setRotation(r=>(r+90)%360)}/>
        {document.fullscreenEnabled && <Tool label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          icon={fullscreen ? Minimize : Maximize} onClick={toggleFullscreen}/>}
      </div>
    </div>}
  </div>;
}

function ArticleChat({source,close,chat}) {
  const dialog=useRef(null);
  useLayoutEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  return createPortal(<dialog ref={dialog} className="article-chat" aria-label={"Ask about "+source.title}
    onCancel={event=>{if(event.target===dialog.current){event.preventDefault();close();}}}>
    <div className="reader-frame">
      <ReaderChat source={source} chat={chat} visible hide={close}/>
    </div>
  </dialog>,document.body);
}

export default function Reader(props) {
  return props.source.type==="article" ? <ArticleChat {...props}/> : <FileReaderView {...props}/>;
}

function FileReaderView({source, close, chat}) {
  const eligible=canAskPdf(source);
  const [asking,setAsking]=useState(eligible && !!source.ask);
  const trigger=useRef(null);
  function hide() {
    setAsking(false);
    trigger.current?.focus();
  }
  const dialog = useRef(null);
  const frame = useRef(null);
  const [doc,setDoc] = useState(null);
  const [error,setError] = useState("");
  const [fullscreen,setFullscreen] = useState(false);
  const [fullscreenError,setFullscreenError] = useState(false);
  const [attempt,retry] = useState(0);
  const format = readerFormat(source);
  const image = format!=="pdf";
  useLayoutEffect(()=>{
    const node = dialog.current;
    node.showModal();
    const sync = ()=>setFullscreen(document.fullscreenElement===frame.current);
    document.addEventListener("fullscreenchange",sync);
    return ()=>{
      document.removeEventListener("fullscreenchange",sync);
      node.close();
    };
  },[]);
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    let task, url;
    async function load() {
      if (!format) throw Error();
      const response = await fetch(source.url,{signal,cache:"no-store",mode:"same-origin",redirect:"error"});
      if (!response.ok) throw Error();
      if (image) {
        const blob = await response.blob();
        if (signal.aborted) return;
        url = URL.createObjectURL(blob.slice(0,blob.size,format));
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!signal.aborted) setDoc({url,first:{width:img.naturalWidth,height:img.naturalHeight}});
      } else {
        const engine = await import("pdfjs-dist");
        engine.GlobalWorkerOptions.workerSrc = worker;
        const data = new Uint8Array(await response.arrayBuffer());
        if (signal.aborted) return;
        task = engine.getDocument({data,isEvalSupported:false});
        const pdf = await task.promise;
        const first = (await pdf.getPage(1)).getViewport({scale:1});
        if (!signal.aborted) setDoc({pdf,engine,first});
      }
    }
    load().catch(err=>{
      if (!signal.aborted) setError(err.name==="PasswordException" ?
        "This PDF requires a password. Open the original to unlock it." :
        "This file is unavailable or could not be displayed. Try again or open the original.");
    });
    return ()=>{
      controller.abort();
      task?.destroy().catch(()=>{});
      if (url) URL.revokeObjectURL(url);
    };
  },[source.url,format,attempt]);
  const warning = referenceLabel(source);
  return createPortal(<dialog ref={dialog} className="pepper-reader" aria-label={source.title}
    onCancel={event=>{
      if (event.target!==dialog.current) return;
      event.preventDefault();
      if (asking) hide(); else close();
    }}>
    <div ref={frame} className="reader-frame">
      <header>
        <button onClick={close} aria-label="Back to previous view"><ArrowLeft size={18}/> Back</button>
        <div><strong title={source.title}>{source.title}</strong>
          <small title={source.detail}>{source.detail}</small></div>
        {eligible && <button ref={trigger} aria-pressed={asking} disabled={!doc}
          onClick={()=>setAsking(!asking)}>Ask Pepper</button>}
        <a href={source.location || source.url} target="_blank" rel="noreferrer"
          aria-label={image ? "Download original" : "Open original"}>
          {image ? <Download size={16}/> : <ExternalLink size={16}/>}
          <span>{image ? "Download original" : "Open original"}</span></a>
      </header>
      {warning && <div className="reader-notice">{warning} · Check the source date before relying on this guide.</div>}
      {fullscreenError && <div className="reader-notice" role="alert">Fullscreen is unavailable in this window.</div>}
      {doc ? <Viewport doc={doc} title={source.title} term={source.matchedText} source={source}
        chat={eligible ? chat : null} asking={asking} hide={hide} fullscreen={fullscreen} toggleFullscreen={async()=>{
        try {
          setFullscreenError(false);
          if (fullscreen) await document.exitFullscreen();
          else await frame.current.requestFullscreen();
        } catch {setFullscreenError(true);}
      }}/> : <div className="reader-state" role="status">
        {error || "Opening file…"}
        {error && <button onClick={()=>{setError("");retry(i=>i+1);}}>Retry</button>}
      </div>}
    </div>
  </dialog>,document.body);
}
