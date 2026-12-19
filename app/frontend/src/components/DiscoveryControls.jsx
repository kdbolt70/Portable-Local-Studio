import { useMemo } from "react";
import { Bookmark, SlidersHorizontal, ChevronRight, X } from "lucide-react";
import { labels, optionsFor } from "../services/discovery";

export default function DiscoveryControls({ books, view, patch, navigate, historyControls, savedCount }) {
  const options = useMemo(() => optionsFor(books), [books]);
  const active = Object.entries(view.filters).filter(([,value])=>value);
  const change = (key,value) => patch({ filters: key ? { ...view.filters, [key]:value } : {}, limits:{} });
  const browse = !view.book && !view.query && !view.saved && view.category === "all" && !active.length;
  return <div className="discovery-tools">
    <div className="discovery-line">
      {!view.book && <button aria-pressed={view.saved} onClick={()=>navigate(view.saved ? {} : { saved:true })}>
        <Bookmark size={15} /> Saved ({savedCount})
      </button>}
      <details className="discovery-refine">
        <summary><SlidersHorizontal size={15} /> Filters {active.length || ""}</summary>
        <div>{Object.entries(labels).map(([key,label]) =>
          <label key={key}>{label}
            <select value={view.filters[key] || ""} onChange={e=>change(key,e.target.value)}>
              <option value="">All</option>
              {options[key].map(item=><option key={item}>{item}</option>)}
            </select>
          </label>)}</div>
      </details>
      {!view.book && <label className="reading-option">
        <input type="checkbox" checked={historyControls.enabled} onChange={e=>historyControls.change(e.target.checked)} />
        Show recent reading on Home this session
      </label>}
    </div>
    {!!active.length && <div className="discovery-line">
      {active.map(([key,value])=><button key={key} onClick={()=>change(key,"")} aria-label={"Remove "+labels[key]+" filter"}>
        {value} <X size={13} /></button>)}
      <button onClick={()=>change()}>Clear filters</button>
    </div>}
    {browse && options.subject.length>0 && <section>
      <h2>Browse by subject</h2>
      <div className="subject-links">{options.subject.map(value=>
        <button key={value} onClick={()=>navigate({filters:{subject:value}})}>
          {value}<ChevronRight size={15} /></button>)}</div>
    </section>}
    {browse && !!options.format.length && <section className="discovery-line">
      <h2>Browse by format</h2>
      {options.format.map(value=><button key={value} onClick={()=>navigate({filters:{format:value}})}>{value}</button>)}
    </section>}
  </div>;
}
