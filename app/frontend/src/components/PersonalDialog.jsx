import { useEffect, useRef, useState } from "react";
import { Files, FolderOpen, FolderPlus, X, Download, Plus } from "lucide-react";
import { fileSize, statusLabel, count } from "../services/library";

const api = "/api/library/personal";
async function send(body, meta) {
  const response = await fetch(api + (meta ? "/upload" : ""), {
    method: "POST", body: meta ? body : JSON.stringify(body),
    headers: meta ? { "X-Library-File": encodeURIComponent(JSON.stringify(meta)),
      "Content-Type": "application/octet-stream" } : { "Content-Type": "application/json" },
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Please try again.");
  return result;
}

function compatibility(file, formats) {
  const ext = file.name.split(".").pop().toLowerCase();
  if (!formats || ![...formats.text, ...formats.rich, ...formats.opaque].includes(ext)) return "Unsupported";
  if (!file.size || formats.opaque.includes(ext) || (formats.text.includes(ext) && file.size > 8388608)) return "Stored only";
  return ext === "pdf" ? "Needs selectable text" : ext === "xlsx" ? "Some cell text may be missed" : "Can be processed";
}

function Choices({ items, selected, setSelected }) {
  return <div className="personal-list">{items.map(item => <label key={item.id}>
    <input type="checkbox" checked={selected.includes(item.id)} onChange={e => setSelected(e.target.checked ?
      [...selected, item.id] : selected.filter(id => id !== item.id))} />
    {item.title}{item.filename && " · " + fileSize(item.size)}
  </label>)}</div>;
}

export function PersonalDialog({ initial, catalog, close, refresh, complete }) {
  const modal = useRef(null);
  const files = useRef(null);
  const folder = useRef(null);
  const doc = initial.doc && (catalog.libraries[0]?.files.find(d => d.id === initial.doc.id) || initial.doc);
  const group = initial.group;
  const [mode, setMode] = useState(initial.mode);
  const [name, setName] = useState(group?.title || "");
  const [description, setDescription] = useState(group?.description || "");
  const [items, setItems] = useState(initial.items || []);
  const [policy, setPolicy] = useState("stored");
  const [selected, setSelected] = useState(doc?.groups || (group ? group.files.map(d => d.id) : initial.book ? [initial.book] : []));
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const groups = catalog.libraries.slice(1);
  const inventory = catalog.libraries[0]?.files || [];
  const total = items.reduce((sum, f) => sum + f.size, 0);
  const title = { menu: "Add content", review: "Add to Library", edit: "Manage collection", create: "Create collection",
    detail: "Document details", delete: "Delete document?", removeGroup: "Delete collection?" }[mode];
  useEffect(() => {
    const element = modal.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => { modal.current.querySelector("h2").focus(); }, [mode]);

  function select(list) {
    if (!list.length) return;
    setItems(Array.from(list));
    setMode("review");
  }
  async function save(op) {
    setBusy(true);
    setError("");
    try {
      if (op === "review") {
        complete(items, selected, policy);
        close();
        return;
      }
      const result = await send({ op, id: group?.id || doc?.id, title: name, description,
        groups: op === "assign" ? selected : undefined, docs: op === "edit" ? selected : undefined });
      if (creating) {
        setSelected([...selected, result.id]);
        setCreating(false);
        setName("");
        refresh();
      } else {
        close();
        refresh(op, result.id, doc);
      }
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const actions = (label, op, disabled = false) => <footer>
    <button onClick={() => mode === "delete" ? setMode("detail") : mode === "removeGroup" ? setMode("edit") : close()} disabled={busy}>Cancel</button>
    <button className="personal-primary" disabled={busy || disabled} onClick={() => save(op)}>{label}</button>
  </footer>;
  const memberships = <section>
    <h3>Add to collections (optional)</h3>
    <Choices items={groups} selected={selected} setSelected={setSelected} />
    {creating ? <div className="personal-inline">
      <input aria-label="New collection name" placeholder="Collection name" maxLength={120} value={name}
        onChange={e => setName(e.target.value)} />
      <button disabled={busy || !name.trim()} onClick={() => save("create")}>Create</button>
      <button onClick={() => setCreating(false)}>Cancel</button>
    </div> : <button onClick={() => setCreating(true)}><Plus size={16} /> Create collection</button>}
  </section>;

  return <dialog ref={modal} className="personal-dialog" aria-labelledby="personal-title"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header><h2 id="personal-title" tabIndex={-1}>{title}</h2>
      <button aria-label="Close" disabled={busy} onClick={close}><X size={18} /></button></header>
    {mode === "menu" && <>
      <input hidden type="file" multiple ref={files} onChange={e => select(e.target.files)} />
      <input hidden type="file" multiple ref={folder} onChange={e => select(e.target.files)} />
      <div className="personal-drop" onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); select(e.dataTransfer.files); }}>
        <button onClick={() => files.current.click()}><Files /> Add files</button>
        <small>or drop files here</small>
      </div>
      {"webkitdirectory" in document.createElement("input") && <button onClick={() => {
        folder.current.setAttribute("webkitdirectory", ""); folder.current.click();
      }}><FolderOpen size={19} /> Add folder</button>}
      <button onClick={() => setMode("create")}><FolderPlus size={19} /> Create collection</button>
      <small>Search PDF, text, Markdown, CSV, HTML, JSON, XML, DOCX, XLSX, PPTX and EPUB files. Images and older Office documents are stored only.</small>
    </>}
    {mode === "review" && <>
      <strong>{count(items.length, "file")} · {fileSize(total)} selected</strong>
      <div className="personal-list">{items.map((f, i) => <div className="personal-file" key={i}>
        <span>{f.webkitRelativePath || f.name}<small>{fileSize(f.size)} · {compatibility(f, catalog.formats)}</small></span>
        <button aria-label={"Remove " + f.name} onClick={() => setItems(items.filter((_, j) => i !== j))}><X size={16} /></button>
      </div>)}</div>
      {total >= catalog.free && <p role="alert">Not enough room. Remove some files to continue.</p>}
      <small>Originals will be copied to the drive. {fileSize(catalog.free)} free. Processing needs extra space.
        Identical files keep their current access. Unsupported files will be skipped.</small>
      {memberships}
      <section><h3>Document access</h3>
        {Object.entries({ stored: "Stored only · find by name", search: "Searchable · no AI access",
          ai: "Searchable and available to local AI when selected" }).map(([id,label]) =>
          <label key={id}><input type="radio" name="access" checked={policy === id} onChange={() => setPolicy(id)} />{label}</label>)}
        <small>Applies to eligible new files. Stored only skips content indexing. Files are not encrypted. Keep sensitive records outside the Library in protected storage.</small>
      </section>
      {actions("Add to Library", "review", !items.length || creating || total >= catalog.free)}
    </>}
    {(mode === "edit" || mode === "create") && <>
      <label className="personal-field">Collection name<input value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>
      <label className="personal-field">Description (optional)<textarea value={description} maxLength={1000}
        onChange={e => setDescription(e.target.value)} /></label>
      {mode === "edit" && <>
        <h3>Documents · {selected.length} selected</h3>
        <input type="search" value={filter} aria-label="Find existing documents" placeholder="Find existing documents"
          onChange={e => setFilter(e.target.value)} />
        <Choices items={inventory.filter(d => d.filename.toLowerCase().includes(filter.toLowerCase()))}
          selected={selected} setSelected={setSelected} />
        <button onClick={() => setMode("removeGroup")}>Delete collection…</button>
      </>}
      {actions(group ? "Save changes" : "Create collection", mode, !name.trim())}
    </>}
    {mode === "detail" && <>
      <strong>{doc.filename}</strong>
      <small>{doc.folder && doc.folder + " · "}{fileSize(doc.size)} · Added {new Date(doc.added).toLocaleString()}</small>
      <p>{statusLabel[doc.status]} {doc.error}</p>
      {doc.status === "stored" && <small>File contents are excluded from search and AI.</small>}
      <div className="personal-inline"><a href={doc.url + "?download"}><Download size={16} /> Download original</a>
        {["partial","failed"].includes(doc.status) && <button onClick={() => save("retry")}>Retry processing</button>}</div>
      {memberships}
      <button onClick={() => setMode("delete")}>Delete document…</button>
      {actions("Save changes", "assign", creating)}
    </>}
    {mode === "delete" && <>
      <p>Permanently delete the Library copy of <strong>{doc.filename}</strong> from all collections and remove its search data?</p>
      <p>Your original source file and previous conversations will remain. To remove only a membership, cancel and uncheck that collection in Details.</p>
      {actions("Delete document", "delete")}
    </>}
    {mode === "removeGroup" && <>
      <p>Delete <strong>{group.title}</strong>? Your documents will remain available in My documents and other collections.</p>
      {actions("Delete collection", "removeGroup")}
    </>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}

export async function importDocuments(items, groups, policy, progress, refresh) {
  const messages = [];
  let added = 0;
  for (const [index, file] of items.entries()) {
    progress({ label: "Importing " + (index + 1) + " of " + items.length + " · " + file.name, messages, busy: true });
    try {
      const folder = (file.webkitRelativePath || "").split("/").slice(0,-1).join("/");
      const result = await send(file, { filename: file.name, folder, groups, policy });
      if (result.duplicate) messages.push(file.name + " already exists as " + result.duplicate + ". Memberships updated, access unchanged.");
      else {
        added++;
        if (result.limited) messages.push(file.name + " was stored only. Content processing is unavailable.");
      }
    } catch (err) { messages.push(file.name + " · " + err.message); }
    if (index === 0 || index % 25 === 24) refresh();
  }
  refresh();
  progress({ label: count(added,"document") + " added to My documents", messages });
}

export async function retryCleanup(id) {
  await send({ op: "delete", id });
}
