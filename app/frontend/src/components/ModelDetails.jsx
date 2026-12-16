import { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { FitDetails } from "./ModelAdvice";
import { formatBytes, verifyModel } from "../services/api";
import { modelName, publisher } from "../services/chatModels";
import "../styles/model-details.css";

const capabilities = [
  ["chat", "Chat"], ["vision", "Image understanding"],
  ["thinking", "Optional thinking"], ["toolCalling", "Tool calling"],
];
const outcomes = {
  match: "Matches catalog", mismatch: "Checksum mismatch", missing: "File missing",
  linked: "External link skipped", untracked: "Calculated without a reference",
};

function Fact({ label, children }) {
  return <div><dt>{label}</dt><dd>{children || "Unknown"}</dd></div>;
}

function FileCheck({ model, files, onVerified }) {
  const request = useRef(null);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState([]);
  const [message, setMessage] = useState("");
  const hasReference = files.some(file => file.expected);
  useEffect(() => () => request.current?.abort(), []);

  async function check() {
    const controller = new AbortController();
    request.current = controller;
    setResults([]);
    setMessage("");
    setProgress({ bytes: 0 });
    try {
      const checked = await verifyModel(model.filename, controller.signal, setProgress);
      if (!controller.signal.aborted) {
        setResults(checked);
        await onVerified();
      }
    } catch (error) {
      setMessage(controller.signal.aborted ? "Check cancelled." : error.message);
    } finally {
      request.current = null;
      setProgress(null);
    }
  }

  const failed = results.some(file => file.status === "mismatch" || file.status === "missing");
  return (
    <section>
      <h3>File integrity</h3>
      <p>{hasReference
        ? "Check the files against the local Pepper catalog. This reads each file in full and may take a few minutes."
        : "No catalog checksum is available. You can calculate SHA-256 to compare with a trusted source."}</p>
      <div className="model-check-actions">
        {progress ? <>
          <progress aria-label="File check progress" max={progress.total || 1} value={progress.bytes} />
          <span>{progress.total ? Math.min(99, Math.floor(100 * progress.bytes / progress.total)) + "%" : "Starting…"}</span>
          <button type="button" className="btn" onClick={() => request.current?.abort()}>Cancel</button>
        </> : <button type="button" className="btn" disabled={model.missing || !!model.linkedFrom} onClick={check}>
          {hasReference ? "Verify integrity" : "Calculate SHA-256"}
        </button>}
      </div>
      <div role="status">
        {message}
        {model.linkedFrom && "Only files stored on the Pepper drive can be checked."}
        {failed && <p className="model-check-alert">Check failed. Compare the files with your master copy before loading.</p>}
        {results.map((file, i) => <div key={i} className="model-check-result">
          <strong>{i ? "Projector" : "Model"} · {outcomes[file.status]}</strong>
          {file.actual && <code>{file.actual}</code>}
          {file.status === "mismatch" && <>Expected <code>{file.expected}</code></>}
        </div>)}
      </div>
    </section>
  );
}

export default function ModelDetails({ model, runtime, onClose, onVerified, fit }) {
  const dialog = useRef(null);
  const meta = model.metadata || {};
  const record = model.catalog;
  const source = record?.source;
  const files = model.files || [{ filename: model.filename, sizeBytes: model.sizeBytes, expected: record?.sha256 }];
  const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const tokens = value => value ? value.toLocaleString() + " tokens" : null;

  useEffect(() => {
    const panel = dialog.current;
    panel.showModal();
    return () => panel.close();
  }, []);

  return (
    <dialog className="model-details" ref={dialog} aria-labelledby="model-details-title"
      onCancel={onClose} onClick={event => { if (event.target === dialog.current) onClose(); }}>
      <header>
        <div>
          <h2 id="model-details-title">{modelName(model)}</h2>
          <p>{[publisher(model), model.packaged || record?.included ? "Included with Pepper" : "Additional model",
            runtime && "Loaded"].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close model details"><X size={19} /></button>
      </header>
      <div className="model-details-scroll">
        {model.missing && <p className="model-check-alert">File unavailable. Restore the original file and refresh My models.</p>}
        {model.eligibility?.warning ? <p className="model-check-alert">
          <strong>{model.eligibility.label} &middot; </strong>{model.eligibility.warning}
        </p> : record?.description && <p>{record.description}</p>}
        {!model.missing && model.eligibility?.reason && <p className="model-check-alert">{model.eligibility.reason}</p>}
        {model.identity === "verified" && <p>Checksum verified for this Studio session.</p>}
        <FitDetails row={fit} />
        <FileCheck model={model} files={files} onVerified={onVerified} />
        <section>
          <h3>Capabilities</h3>
          <dl className="model-capabilities">
            {capabilities.map(([key, label]) => {
              const rating = model.capabilities?.[key] || "unknown";
              return <Fact key={key} label={label}><span data-rating={rating}>{rating}</span></Fact>;
            })}
          </dl>
          <p>Verified means tested in Pepper. Detected means the chat template suggests support. Unknown means there’s too little evidence. Unsupported applies to the tested setup.</p>
          {files[1] && !model.visionAvailable && <p className="model-check-alert">Image input unavailable. The required projector is missing or has changed.</p>}
        </section>
        <section>
          <h3>Model information</h3>
          <dl>
            <Fact label="Architecture">{meta.architecture}</Fact>
            <Fact label="Parameters">{meta.parameters?.toLocaleString() || (meta.sizeLabel && "≈ " + meta.sizeLabel)}</Fact>
            <Fact label="Quantization">{meta.quantization}</Fact>
            <Fact label="Native context">{tokens(meta.contextLength)}</Fact>
            <Fact label="Running context">{runtime ? tokens(runtime.contextSize) : "Not loaded"}</Fact>
            {runtime && <Fact label="Backend">{runtime.llmBackendMode}</Fact>}
          </dl>
          <p>Quantization reduces memory use by storing weights at lower precision. Context is the space for chat history, sources and the next reply. The running limit can be smaller than the model’s native limit.</p>
        </section>
        <section>
          <h3>Storage</h3>
          <dl>
            {files.map((file, i) => <Fact key={i} label={i ? "Vision projector" : "Model"}>
              {file.missing ? "Missing" : formatBytes(file.sizeBytes) + (file.linked ? " (linked)" : "")}
            </Fact>)}
            {files.length > 1 && <Fact label="Total present">{formatBytes(total)}</Fact>}
          </dl>
          {files[1] && <p>The projector lets the chat model interpret images.</p>}
        </section>
        <section>
          <h3>Source</h3>
          <dl>
            <Fact label="Publisher">{publisher(model)}</Fact>
            <Fact label="GGUF provider">{source?.provider}</Fact>
            <Fact label="Repository">{source?.url && <a href={source.url} target="_blank" rel="noreferrer">
              Hugging Face <ExternalLink size={13} aria-hidden="true" /></a>}</Fact>
            <Fact label="License">{source?.license || (record ? "Pending review" : "Unknown")}</Fact>
          </dl>
        </section>
        <details>
          <summary>Technical details</summary>
          <dl>
            <Fact label="GGUF name">{meta.name}</Fact>
            <Fact label="Family">{meta.family}</Fact>
            <Fact label="Tokenizer">{meta.tokenizer}</Fact>
            <Fact label="Tensors">{meta.tensors?.toLocaleString()}</Fact>
            {meta.fileType != null && <Fact label="GGUF file type">{String(meta.fileType)}</Fact>}
            {record && <Fact label="Catalog ID">{record.id}</Fact>}
            {record && <Fact label="Review status">{model.eligibility?.label || record.status}</Fact>}
          </dl>
          {files.map((file, i) => <div key={i}>
            <p>{i ? "Projector file" : "Model file"}</p><code>{file.filename || "Missing"}</code>
            {file.expected && <><p>Catalog SHA-256</p><code>{file.expected}</code></>}
          </div>)}
          {meta.templateHash && <><p>Chat template SHA-256</p><code>{meta.templateHash}</code></>}
        </details>
      </div>
    </dialog>
  );
}
