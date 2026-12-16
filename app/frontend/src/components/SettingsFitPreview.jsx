import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { getTextInventory } from "../services/api";
import { modelName } from "../services/chatModels";
import { configurationLabel, draftAdjustment, memoryLabel, previewModel } from "../services/modelAdvice";
import { FitBadge, useModelAdvice } from "./ModelAdvice";

const empty = [];

export default function SettingsFitPreview({ draft, setDraft, running }) {
  const [inventory, setInventory] = useState(null);
  const [selection, setSelection] = useState("");
  const [version, refresh] = React.useReducer(n => n + 1, 0);
  useEffect(() => {
    let cancelled = false;
    getTextInventory().then(({ models, preference }) => {
      if (!cancelled) setInventory({
        models: models.filter(m => !m.isProjector && !m.missing && !m.linkedFrom && m.eligibility?.manual),
        previous: preference?.filename,
      });
    }).catch(() => { if (!cancelled) setInventory({ failed: true }); });
    return () => { cancelled = true; };
  }, [version]);

  const models = inventory?.models || empty;
  const model = previewModel(models, selection, running, inventory?.previous);
  const advice = useModelAdvice(!!model, models, running, draft, undefined, model?.filename);
  const row = model && advice.rowFor(model);
  const active = advice.report?.snapshot?.activeModel || running;
  const warning = model?.eligibility?.warning;
  const suggestion = !warning && !active && draftAdjustment(row);
  const message = !inventory ? "Reading local models…" :
    inventory.failed ? "Could not read the model list. Refresh to try again." :
    !model ? "Add a local chat model to preview memory use." :
    warning ? model.eligibility.label + " · " + warning :
    advice.pending ? "Estimating memory for these settings…" :
    !row ? "Estimate unavailable. Refresh to check again." : null;

  return <section className="model-advice settings-fit" aria-label="Model fit preview">
    <div className="advice-toolbar">
      <strong><label htmlFor="fit-preview-model">Preview model</label></strong>
      {model && <select id="fit-preview-model" value={model.filename} onChange={e => setSelection(e.target.value)}>
        {models.map(m => <option key={m.filename} value={m.filename}>{modelName(m)}</option>)}
      </select>}
      <button type="button" className="advice-refresh" aria-label="Refresh models and estimate" title="Refresh models and estimate"
        onClick={() => { setInventory(null); refresh(); }} disabled={!inventory}><RefreshCw size={16} aria-hidden="true" /></button>
    </div>
    <div className="settings-fit-summary" role="status">
      {active && <div>Running now · {modelName(models.find(m => m.filename === active) || { filename: active })}</div>}
      {message ? <span>{message}</span> : <>
        <FitBadge advice={advice} model={model} showNote={row.fit !== "fits" && !suggestion} />
        {row.settings && <div>{configurationLabel({ ...row.settings, preferredBackend: row.backend })}
          {" · Batch "}{row.settings.batchSize}{" · KV "}{row.settings.cacheTypeK} / {row.settings.cacheTypeV}</div>}
        {[[row.ram, "RAM"], [row.vram, row.vram?.shared ? "Shared GPU memory" : "VRAM"]].map(([pool, label]) =>
          pool && <div key={label}>{label} · {memoryLabel(pool.required)} estimated / {memoryLabel(pool.available)} free</div>)}
        {active && <div>Free memory excludes the running model’s allocation. Unload it for a fresh estimate.</div>}
      </>}
    </div>
    {suggestion && <div className="advice-body">
      <strong>Estimated to fit · {suggestion.label}</strong>
      <button type="button" className="advice-load" onClick={() => setDraft(suggestion.apply)}>Use suggested settings</button>
    </div>}
    {model && <div className="advice-hardware">Preview only. Saving applies these settings to future text loads.</div>}
  </section>;
}
