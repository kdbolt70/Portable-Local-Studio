import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ListTree, GalleryVertical, Search, ChevronUp, ChevronDown, X, Bookmark } from "lucide-react";
import PdfBookmarks from "./PdfBookmarks";
import { findPattern, scanPages, outlinePage } from "../services/pdfSearch";

const empty = {pages:new Map(),hits:[],count:0,checked:0,empty:0,unreadable:0};

export function usePdfNavigation(pdf, term, surface, go) {
  const [panel,setPanel] = useState("");
  const [finding,setFinding] = useState(!!term);
  const [query,setQuery] = useState(term || "");
  const [matchCase,setCase] = useState(false);
  const [whole,setWhole] = useState(false);
  const [results,setResults] = useState(empty);
  const [active,setActive] = useState(null);
  const [outline,setOutline] = useState(null);
  const input = useRef(null);
  const cache = useRef(new Map());
  const jump = useRef(go);
  const pending = useRef(null);
  useLayoutEffect(()=>{ jump.current=go; });

  useEffect(()=>{
    if (!pdf) return;
    let ignore=false;
    pdf.getOutline().then(items=>{if (!ignore) setOutline(items || []);})
      .catch(()=>{if (!ignore) setOutline([]);});
    return ()=>{ignore=true;};
  },[pdf]);

  function select(hit) {
    if (!hit) return;
    const target = {...hit};
    pending.current=target;
    setActive(target);
    jump.current(hit.number);
  }
  function move(step) {
    if (results.count) select(results.hits[((active?.index || 0)+step+results.count)%results.count]);
  }
  function closeFind() {
    setFinding(false);
    if (panel==="Results") setPanel("");
    surface.current.focus({preventScroll:true});
  }
  function focusFind() {
    setFinding(true);
    input.current?.focus();
    input.current?.select();
  }
  useEffect(()=>{
    if (!pdf) return;
    function key(event) {
      if (event.target.closest?.(".reader-chat")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") {
        event.preventDefault();
        focusFind();
      } else if (event.key==="Escape" && (finding || panel) && event.target.getAttribute?.("aria-label")!=="Page number") {
        event.preventDefault();
        if (finding) closeFind();
        else {setPanel("");surface.current.focus({preventScroll:true});}
      }
    }
    document.addEventListener("keydown",key);
    return ()=>document.removeEventListener("keydown",key);
  },[pdf,finding,panel]);
  useEffect(()=>{
    if (finding) {input.current?.focus();input.current?.select();}
  },[finding]);
  useEffect(()=>{
    pending.current=null;
    setResults(empty);
    setActive(null);
    if (!finding || !pdf) return;
    const pattern = findPattern(query,matchCase,whole);
    if (!pattern) return;
    const controller = new AbortController();
    let first=true;
    const timer = setTimeout(()=>{
      scanPages(pdf,pattern,cache.current,controller.signal,next=>{
        setResults(next);
        if (first && next.count) {
          first=false;
          select(next.hits[0]);
        }
      });
    },180);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[pdf,finding,query,matchCase,whole]);

  return {cache:cache.current,panel,setPanel,finding,closeFind,focusFind,input,query,setQuery,matchCase,setCase,whole,setWhole,
    results,active,pending,select,move,outline};
}

export function PdfTools({nav,count,bookmarks,current}) {
  const {panel,setPanel,outline,results,active} = nav;
  const scanning = nav.query.trim() && results.checked<count;
  const feedback = !nav.query.trim() ? "" : results.count ? (active.index+1)+" of "+results.count :
    scanning ? "" : results.empty===count ? "No searchable text. This PDF may be scanned." :
    results.unreadable===count ? "Unable to read PDF text." : "No matches";
  const toggle = name => setPanel(panel===name ? "" : name);
  return <div className="pdf-tools">
    <nav aria-label="PDF navigation">
      {!!outline?.length && <button aria-pressed={panel==="Contents"} onClick={()=>toggle("Contents")}>
        <ListTree size={16}/>Contents</button>}
      <button aria-pressed={panel==="Thumbnails"} onClick={()=>toggle("Thumbnails")}>
        <GalleryVertical size={16}/>Thumbnails</button>
      <button aria-pressed={nav.finding} onClick={nav.focusFind} title="Find in PDF (Ctrl+F)">
        <Search size={16}/>Find</button>
      <button aria-pressed={panel==="Bookmarks"} onClick={()=>toggle("Bookmarks")}>
        Bookmarks{bookmarks.marks.size>0 && " ("+bookmarks.marks.size+")"}</button>
      <button className="pdf-pin" disabled={!current} aria-pressed={bookmarks.marks.has(current)}
        title={bookmarks.marks.has(current) ? "Remove bookmark" : "Bookmark this page"}
        aria-label="Bookmark this page"
        onClick={()=>bookmarks.change(current,bookmarks.marks.has(current) ? null : "")}>
        <Bookmark size={17} fill={bookmarks.marks.has(current) ? "currentColor" : "none"}/>
      </button>
    </nav>
    {bookmarks.error && <small role="alert">Unable to access saved pages. Check browser storage.</small>}
    {nav.finding && <div className="pdf-find" role="search">
      <div className="pdf-query">
        <input ref={nav.input} type="search" aria-label="Find in PDF" placeholder="Find in PDF" maxLength={500}
          value={nav.query} onChange={e=>nav.setQuery(e.target.value)}
          onKeyDown={e=>{if (e.key==="Enter") {e.preventDefault();nav.move(e.shiftKey ? -1 : 1);}}}/>
        <button aria-label="Previous match" disabled={!results.count} onClick={()=>nav.move(-1)}><ChevronUp size={17}/></button>
        <button aria-label="Next match" disabled={!results.count} onClick={()=>nav.move(1)}><ChevronDown size={17}/></button>
        <button aria-label="Close search" onClick={nav.closeFind}><X size={17}/></button>
      </div>
      <label><input type="checkbox" checked={nav.matchCase} onChange={e=>nav.setCase(e.target.checked)}/>Match case</label>
      <label><input type="checkbox" checked={nav.whole} onChange={e=>nav.setWhole(e.target.checked)}/>Whole words</label>
      <button aria-pressed={panel==="Results"} disabled={!results.count && panel!=="Results"}
        onClick={()=>toggle("Results")}>Results</button>
      <span role="status">{feedback}{scanning && (feedback ? " · " : "")+"Searching page "+(results.checked+1)+" of "+count}
        {!!results.unreadable && " · Pages skipped: "+results.unreadable}</span>
    </div>}
  </div>;
}

function Contents({items,open}) {
  return items.map((item,index)=>{
    const link = item.dest!=null ? <button onClick={()=>open(item.dest)}>{item.title}</button> : <span>{item.title}</span>;
    return item.items?.length ? <details key={index}>
      <summary>{link}</summary>
      <Contents items={item.items} open={open}/>
    </details> : <div key={index}>{link}</div>;
  });
}

function Thumbnail({pdf,number,rotation}) {
  const ref = useRef(null);
  useEffect(()=>{
    let stopped=false, task;
    const canvas=ref.current;
    async function paint() {
      const page=await pdf.getPage(number);
      if (stopped) return;
      const angle=(page.rotate+rotation)%360;
      const base=page.getViewport({scale:1,rotation:angle});
      const viewport=page.getViewport({scale:Math.min(252/base.width,288/base.height),rotation:angle});
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      task=page.render({canvasContext:canvas.getContext("2d"),viewport});
      await task.promise;
    }
    paint().catch(()=>{if (!stopped) canvas.hidden=true;});
    return ()=>{stopped=true;task?.cancel();};
  },[pdf,number,rotation]);
  return <canvas ref={ref} aria-hidden="true"/>;
}

// Keep the sidebar bounded even for a thousand pages or a very common search term.
function WindowList({count,selected,height,render}) {
  const ref=useRef(null);
  const [range,setRange]=useState([0,10]);
  useLayoutEffect(()=>{
    const box=ref.current;
    const refresh=()=>setRange([Math.max(0,Math.floor(box.scrollTop/height)-1),
      Math.ceil((box.scrollTop+box.clientHeight)/height)+1]);
    const observer=new ResizeObserver(refresh);
    observer.observe(box);
    box.addEventListener("scroll",refresh);
    refresh();
    return ()=>{observer.disconnect();box.removeEventListener("scroll",refresh);};
  },[height]);
  useLayoutEffect(()=>{
    const box=ref.current;
    if (selected*height<box.scrollTop || (selected+1)*height>box.scrollTop+box.clientHeight)
      box.scrollTop=Math.max(0,selected*height-(box.clientHeight-height)/2);
  },[selected,height]);
  const rows=[];
  for (let i=range[0];i<Math.min(count,range[1]);i++) rows.push(
    <div key={i} style={{position:"absolute",top:i*height,height,width:"100%"}}>{render(i)}</div>);
  return <div ref={ref} className="pdf-list" tabIndex={0}>
    <div style={{height:count*height,position:"relative"}}>{rows}</div>
  </div>;
}

export function PdfPanel({nav,pdf,current,rotation,go,bookmarks}) {
  const [error,setError]=useState(false);
  const {panel,outline,results,active}=nav;
  if (!panel) return null;
  function jump(callback) {
    callback();
    if (window.matchMedia("(max-width: 720px)").matches) nav.setPanel("");
  }
  async function follow(dest) {
    setError(false);
    const page=await outlinePage(pdf,dest).catch(()=>null);
    if (page) jump(()=>go(page));
    else setError(true);
  }
  return <aside className="pdf-panel" aria-label={panel}>
    <div className="pdf-heading"><strong>{panel}</strong>
      <button onClick={()=>nav.setPanel("")} aria-label="Close navigation"><X size={16}/></button></div>
    {panel==="Bookmarks" && <PdfBookmarks bookmarks={bookmarks} current={current} jump={page=>jump(()=>go(page))}/>}
    {panel==="Contents" && <div className="pdf-outline">
      {error && <p role="alert">This destination is unavailable.</p>}
      <Contents items={outline} open={follow}/>
    </div>}
    {panel==="Thumbnails" && <WindowList key="thumbs" count={pdf.numPages} selected={current-1} height={182}
      render={i=><button className="pdf-thumb" aria-current={current===i+1 ? "page" : undefined}
        onClick={()=>jump(()=>go(i+1))}>
        <Thumbnail pdf={pdf} number={i+1} rotation={rotation}/>Page {i+1}
      </button>}/>}
    {panel==="Results" && <WindowList key="results" count={results.count} selected={active?.index || 0} height={114}
      render={i=>{
        const hit=results.hits[i], text=results.pages.get(hit.number).text;
        return <button className="pdf-excerpt" aria-current={i===active?.index} onClick={()=>jump(()=>nav.select(hit))}>
          <strong>Page {hit.number}</strong>
          <span>{hit.from>36 && "…"}{text.slice(Math.max(0,hit.from-36),hit.from)}
            <mark>{text.slice(hit.from,hit.to)}</mark>{text.slice(hit.to,hit.to+90)}</span>
        </button>;
      }}/>}
  </aside>;
}
