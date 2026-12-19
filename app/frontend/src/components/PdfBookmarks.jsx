import {useEffect,useState} from "react";
import {Pencil, Trash2} from "lucide-react";
import {readBookmarks,saveBookmarks,labelLimit} from "../services/pdfBookmarks";

export function useBookmarks(url,count,current) {
  const [data,setData]=useState(()=>url ? readBookmarks(url,count) : {marks:new Map()});
  const [error,setError]=useState(!!data.error);
  function update(next) {
    setError(!saveBookmarks(url,next));
    setData(next);
  }
  useEffect(()=>{
    if (current && data.resume && data.resume!==current) update({...data,resume:current});
  },[current,data,url]);
  function change(page,label) {
    const marks=new Map(data.marks);
    if (label===null) marks.delete(page);
    else marks.set(page,label.trim());
    update({...data,marks});
  }
  return {...data,error,change,remember:page=>update({...data,resume:page})};
}

export default function PdfBookmarks({bookmarks,current,jump}) {
  const {marks,change,remember,resume}=bookmarks;
  const [editing,setEditing]=useState(null);
  return <div className="pdf-bookmarks">
    <label><input type="checkbox" checked={!!resume} onChange={e=>remember(e.target.checked ? current : null)}/>
      Remember last page</label>
    <small>Saved in this browser for this PDF.</small>
    <button disabled={marks.has(current)} onClick={()=>change(current,"")}>
      {marks.has(current) ? "Page "+current+" bookmarked" : "Bookmark page "+current}
    </button>
    {[...marks].sort(([a],[b])=>a-b).map(([page,label])=>editing===page ?
      <form key={page} onSubmit={e=>{
        e.preventDefault();
        change(page,e.currentTarget.elements.label.value);
        setEditing(null);
      }} onKeyDown={e=>{
        if (e.key==="Escape") {e.preventDefault();e.stopPropagation();setEditing(null);}
      }}>
        <label>Label for page {page}
          <input autoFocus name="label" maxLength={labelLimit} defaultValue={label} placeholder={"Page "+page}/>
        </label>
        <button type="submit">Save</button>
        <button type="button" onClick={()=>setEditing(null)}>Cancel</button>
      </form> :
      <div key={page}>
        <button aria-current={current===page ? "page" : undefined} onClick={()=>jump(page)}>
          {label && <strong>{label}</strong>}Page {page}
        </button>
        <button aria-label={"Edit label for page "+page} title="Edit label" onClick={()=>setEditing(page)}><Pencil size={15}/></button>
        <button aria-label={"Remove bookmark for page "+page} title="Remove bookmark" onClick={()=>change(page,null)}><Trash2 size={15}/></button>
      </div>)}
  </div>;
}
