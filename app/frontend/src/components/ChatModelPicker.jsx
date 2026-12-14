import "../styles/chat-models.css";
import React, { useRef, useEffect } from "react";
import { ChevronDown, Power, X } from "lucide-react";
import { modelName, modelDetails } from "../services/chatModels";

export default function ChatModelPicker({ models, active, lastUsed, busy, onSelect, onOpen, onManage }) {
  const trigger = useRef(null);
  const dialog = useRef(null);
  const current = models.find(model => model.filename === active);

  useEffect(() => {
    const close = () => dialog.current?.close();
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, []);

  function open() {
    onOpen();
    const panel = dialog.current;
    const rect = trigger.current.getBoundingClientRect();
    // Native dialogs escape the composer's clipping and handle Escape and focus.
    panel.showModal();
    const above = rect.top > window.innerHeight - rect.bottom;
    const space = (above ? rect.top : window.innerHeight - rect.bottom) - 20;
    const centered = space < 390;
    const height = Math.min(520, centered ? window.innerHeight - 32 : space);
    const left = Math.max(10, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 10));
    Object.assign(panel.style, {
      left: centered ? "50%" : left + "px",
      transform: centered ? "translate(-50%, -50%)" : "none",
      top: centered ? "50%" : above ? "auto" : rect.bottom + 8 + "px",
      bottom: !centered && above ? window.innerHeight - rect.top + 8 + "px" : "auto",
      maxHeight: height + "px",
    });
    (panel.querySelector('[aria-pressed="true"]') || panel.querySelector("[data-last-used]") || panel.querySelector("[data-choice]:enabled"))?.focus();
  }

  function select(filename) {
    dialog.current.close();
    if (filename !== active) onSelect(filename);
  }

  return (
    <div className="chat-model-picker">
      <button ref={trigger} type="button" className="chat-model-trigger" disabled={busy}
        aria-haspopup="dialog" onClick={open} title={active || "Choose a chat model"}>
        {active && <span className="chat-model-dot" aria-hidden="true" />}
        <span className="chat-model-trigger-label">{modelName(current || { filename: active })}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="chat-model-panel" aria-label="Choose a chat model"
        onClick={event => {
          if (event.target !== dialog.current) return;
          const box = dialog.current.getBoundingClientRect();
          if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.current.close();
        }}>
        <header>
          <strong>Chat models</strong>
          <button type="button" aria-label="Close model picker" onClick={() => dialog.current.close()}><X size={17} /></button>
        </header>
        <div className="chat-model-choices">
          {!models.length && <p>No chat models found. Add one in Models.</p>}
          {models.map(model => {
            const loaded = active === model.filename;
            const previous = !active && lastUsed === model.filename;
            const restricted = model.catalog?.status === "restricted";
            return (
              <button key={model.filename} type="button" data-choice="" data-last-used={previous || undefined} aria-pressed={loaded}
                disabled={model.missing} title={model.filename} onClick={() => select(model.filename)}>
                <span className="chat-model-choice-title">
                  <strong>{modelName(model)}</strong>
                  {restricted && <span className="chat-model-warning">Restricted</span>}
                  {previous && <span className="inventory-badge">Last used</span>}
                  {loaded && <span className="chat-model-menu-badge">Loaded</span>}
                </span>
                {model.catalog?.description && <span>{model.catalog.description}</span>}
                <small>{model.missing ? "File unavailable" : modelDetails(model)}</small>
              </button>
            );
          })}
        </div>
        <footer>
          <button type="button" onClick={() => { dialog.current.close(); onManage(); }}>Manage models</button>
          {active && <button type="button" onClick={() => select("")}><Power size={14} /> Unload</button>}
        </footer>
      </dialog>
    </div>
  );
}
