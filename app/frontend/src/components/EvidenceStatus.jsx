import { BookOpen, Brain, CircleAlert, FileQuestion, Globe2, Library, Paperclip, TriangleAlert } from "lucide-react";

const icons = { cited: BookOpen, limited: TriangleAlert, withheld: CircleAlert,
  general: Brain, unknown: FileQuestion, web: Globe2, attachment: Paperclip };

export default function EvidenceStatus({ origin, onRetry, disabled }) {
  const Icon = icons[origin.kind];
  return (
    <div className="answer-source" data-state={origin.kind}>
      <div role="status">
        <div className="evidence-heading">
          <strong><Icon size={15} aria-hidden="true" />{origin.label}</strong>
          {origin.detail && <span>{origin.detail}</span>}
        </div>
        {origin.notes?.map(note => <div className="evidence-note" key={note}>{note}</div>)}
      </div>
      {onRetry && <button type="button" disabled={disabled} onClick={onRetry}>
        <Library size={14} aria-hidden="true" />Search Library and retry
      </button>}
    </div>
  );
}
