import React, { useEffect, useState } from "react";
import { Star, CircleCheck, TriangleAlert, CircleHelp, CircleMinus, RefreshCw, Cpu } from "lucide-react";
import { getModelFit } from "../services/api";
import { modelName } from "../services/chatModels";
import { badgeFor, configurationLabel, decisions, fitLabels, memoryLabel, preferences, recommendationFor } from "../services/modelAdvice";
import "../styles/model-advice.css";

const icons = { recommended: Star, fits: CircleCheck, tight: TriangleAlert, unlikely: CircleMinus, unknown: CircleHelp };

export function useModelAdvice(enabled, models, active, settings, preference, previewFilename) {
  const [state, setState] = useState(null);
  const [version, refresh] = React.useReducer(n => n + 1, 0);
  const { preferredBackend, contextSize, gpuLayers, batchSize, ubatchSize, cacheTypeK, cacheTypeV, flashAttn, mmap, mlock } = settings || {};
  const request = React.useMemo(() => ({
    preference, previewFilename, preferredBackend, contextSize, gpuLayers, batchSize, ubatchSize, cacheTypeK, cacheTypeV, flashAttn, mmap, mlock,
  }), [preference, previewFilename, preferredBackend, contextSize, gpuLayers, batchSize, ubatchSize, cacheTypeK, cacheTypeV, flashAttn, mmap, mlock]);
  const key = React.useMemo(() => ({ models, request, active, enabled, version }), [models, request, active, enabled, version]);
  useEffect(() => {
    if (!enabled || !models.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Debounce the inventory refresh on open and quick preference changes.
    const timer = setTimeout(async () => {
      try {
        const report = await getModelFit(request, signal);
        if (!signal.aborted) setState({ key, report });
      } catch {
        if (!signal.aborted) setState({ key, failed: true });
      }
    }, previewFilename ? 400 : 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, enabled, models, request, previewFilename]);
  const current = state?.key === key ? state : null;
  const report = current?.report;
  const winner = !active && report ? recommendationFor(report, models) : null;
  return { report, winner, request, refresh, failed: current?.failed, pending: !current,
    active: active || report?.snapshot?.activeModel,
    rowFor: model => report?.models?.find(row => row.filename === model.filename) };
}

export function FitBadge({ advice, model, showNote = true }) {
  const badge = badgeFor(model, advice.rowFor(model), advice.winner);
  if (!badge) return null;
  const Icon = icons[badge.kind];
  return <span className="fit-line">
    <span className="fit-chip" data-fit={badge.kind}><Icon size={13} aria-hidden="true" />{fitLabels[badge.kind]}</span>
    {showNote && <span>{badge.note}</span>}
  </span>;
}

export function ModelAdvice({ advice, choice, busy, onLoad, compact = false }) {
  const { report, winner, pending, failed, active, refresh, request } = advice;
  const snapshot = report?.snapshot;
  const [preference, setPreference] = choice;
  const setting = report?.recommendedSettings;
  const hardware = snapshot && [
    snapshot.gpuName && snapshot.gpuName !== "Unavailable" ? snapshot.gpuName : "CPU",
    snapshot.vramTotalMiB > 0 && snapshot.memoryKind !== "likely_shared" && memoryLabel(snapshot.vramTotalMiB) + " VRAM",
    memoryLabel(snapshot.ramTotalMiB) + " RAM",
    snapshot.backends?.map(name => name.toUpperCase()).join(" / "),
  ].filter(Boolean).join(" · ");
  const verify = report?.models?.some(row => row.excluded === "verification-required");
  const message = failed ? "Estimate unavailable. You can still choose a model." :
    pending ? "Checking memory and model settings…" :
    active ? "Unload the current model to get a recommendation." :
    advice.candidate ? "Automatic will verify " + modelName(advice.candidate) + " before loading." :
    report?.recommendationReason === "verification-required" ? "Verify a model to include it in recommendations." :
    "No verified model fits these settings comfortably.";
  return <section className="model-advice" aria-label="Model recommendation">
    <div className="advice-toolbar">
      <strong><Cpu size={16} aria-hidden="true" />Fit estimates</strong>
      <select aria-label="Recommendation preference" value={preference} disabled={busy}
        onChange={event => setPreference(event.target.value)}>
        {Object.entries(preferences).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <button className="advice-refresh" type="button" title="Refresh estimates" aria-label="Refresh estimates"
        disabled={busy || pending} onClick={refresh}><RefreshCw size={15} aria-hidden="true" /></button>
    </div>
    {hardware && <div className="advice-hardware">{hardware}</div>}
    <div className="advice-body" role="status">
      {winner ? <>
        <div>
          <strong><Star size={15} aria-hidden="true" />{modelName(winner)}</strong>
          <div>{configurationLabel(setting)}</div>
          {!compact && <div>{decisions[report.recommendationReason]}{verify && " · Verify more models to compare"}</div>}
        </div>
        <button type="button" className="advice-load" disabled={busy}
          onClick={() => onLoad(winner.filename, { request, settings: setting })}>Load recommended model</button>
      </> : <span>{message}</span>}
    </div>
  </section>;
}

export function FitDetails({ row }) {
  if (!row) return null;
  const config = row.configuration;
  const memory = config || row;
  if (!memory.ram) return null;
  return <section>
    <h3>{config ? "Estimated fit with suggested settings" : "Estimated fit on this PC"}</h3>
    <p>{configurationLabel(config?.settings || { ...row.settings, preferredBackend: row.backend })}</p>
    <dl>
      {row.evidence && <div><dt>Estimate source</dt><dd>{row.evidence}</dd></div>}
      {[[memory.ram, "System RAM"], [memory.vram, memory.vram?.shared ? "Shared GPU memory" : "GPU memory"]].map(([pool, label]) =>
        pool && <div key={label}><dt>{label}</dt><dd>{memoryLabel(pool.required)} needed · {memoryLabel(pool.available)} free</dd></div>)}
      {!!row.projectorMiB && <div><dt>Projector allowance</dt><dd>{memoryLabel(row.projectorMiB)} included</dd></div>}
    </dl>
    {row.excluded === "verification-required" && <p>Verify integrity below to include this model in recommendations.</p>}
  </section>;
}
