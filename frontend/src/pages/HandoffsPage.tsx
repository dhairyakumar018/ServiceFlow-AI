import { useState } from "react";
import { api, type HandoffItem } from "../api";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  handoffs: HandoffItem[];
  onDataChanged: () => void;
}

export function HandoffsPage({ handoffs, onDataChanged }: Props) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [actions, setActions] = useState<Record<number, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  async function resolve(id: number) {
    const note = (notes[id] || "").trim();
    if (note.length < 3) {
      setFeedback("Please enter a resolution note (min 3 characters).");
      return;
    }
    setFeedback(null);
    try {
      await api.resolveHandoff(id, { resolution_note: note, action: actions[id] || "resolved" });
      setFeedback(`Handoff #${id} resolved.`);
      onDataChanged();
    } catch (e: unknown) {
      setFeedback(e instanceof Error ? e.message : "Failed to resolve handoff");
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-navy-900">Human Review &amp; Handoff Queue</h2>
        <p className="text-sm text-slate-600">
          Urgent safety escalations, unknown repair quotes, contradictions, and retries requiring operator review.
        </p>
      </div>
      {feedback && <div className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">{feedback}</div>}

      {handoffs.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No human handoff cases recorded yet. Trigger Case 6 (burning smell) or Case 7 (unknown cost) in the Simulator.
        </div>
      ) : (
        <div className="space-y-3">
          {handoffs.map((h) => (
            <div key={h.id} className={`rounded-lg border bg-white p-4 shadow-sm ${h.priority === "critical" && h.status === "open" ? "border-rose-300" : "border-slate-200"}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StatusBadge value={h.priority} />
                  <StatusBadge value={h.status} />
                  <span className="text-sm font-semibold text-navy-900">
                    Case #{h.id} · Visit #{h.visit_id} ({h.customer_name || "Customer"})
                  </span>
                </div>
                <span className="text-xs text-slate-500">{new Date(h.created_at).toLocaleString()}</span>
              </div>
              <p className="mt-2 text-sm text-slate-700">{h.reason}</p>
              {h.status === "open" ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    value={notes[h.id] || ""}
                    onChange={(e) => setNotes({ ...notes, [h.id]: e.target.value })}
                    placeholder="Operator resolution note…"
                    className="flex-1 min-w-[220px] rounded border border-slate-300 px-3 py-1.5 text-sm"
                  />
                  <select
                    value={actions[h.id] || "resolved"}
                    onChange={(e) => setActions({ ...actions, [h.id]: e.target.value })}
                    className="rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                  >
                    <option value="resolved">Mark Resolved</option>
                    <option value="confirmed">Confirm Visit</option>
                    <option value="cancelled">Cancel Visit</option>
                  </select>
                  <button onClick={() => resolve(h.id)} className="rounded bg-navy-800 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-navy-700">
                    Resolve
                  </button>
                </div>
              ) : (
                <div className="mt-2 rounded bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800">
                  Resolved: {h.resolution_note}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
