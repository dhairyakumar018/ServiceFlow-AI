import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { api, type HandoffItem, type RunState } from "../api";
import { JsonViewer } from "../components/JsonViewer";
import { InitialAvatar, StatusBadge } from "../components/StatusBadge";

interface Props {
  handoffs: HandoffItem[];
  onDataChanged: () => void;
}

export function HandoffsPage({ handoffs, onDataChanged }: Props) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [actions, setActions] = useState<Record<number, string>>({});
  const [expanded, setExpanded] = useState<number | null>(null);
  const [runDetails, setRunDetails] = useState<Record<string, RunState>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");

  const filtered = handoffs.filter((h) => statusFilter === "all" || h.status === statusFilter);

  async function toggleExpand(h: HandoffItem) {
    if (expanded === h.id) {
      setExpanded(null);
      return;
    }
    setExpanded(h.id);
    if (h.run_id && !runDetails[h.run_id]) {
      try {
        const rs = await api.getRun(h.run_id);
        setRunDetails((prev) => ({ ...prev, [h.run_id!]: rs }));
      } catch {
        /* ignore */
      }
    }
  }

  async function resolve(id: number) {
    const note = (notes[id] || "").trim();
    if (note.length < 3) {
      setFeedback("Enter a resolution note (minimum 3 characters).");
      return;
    }
    setFeedback(null);
    try {
      await api.resolveHandoff(id, { resolution_note: note, action: actions[id] || "resolved" });
      setFeedback(`Escalation #${id} resolved.`);
      onDataChanged();
    } catch (e: unknown) {
      setFeedback(e instanceof Error ? e.message : "Failed to resolve escalation");
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">Human Review Queue</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Urgent safety cases, unknown repair quotes, contradictions, and exhausted retries awaiting operator resolution.
          </p>
        </div>
        <div className="flex gap-1 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
          {(["all", "open", "resolved"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`rounded px-2.5 py-1 text-xs font-medium capitalize ${
                statusFilter === s
                  ? "bg-blue-600 text-white"
                  : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
          {feedback}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-700 dark:bg-slate-900">
          No escalation cases match this filter.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((h) => {
            const isCritical = h.priority === "critical" && h.status === "open";
            const rs = h.run_id ? runDetails[h.run_id] : null;
            return (
              <div
                key={h.id}
                className={`overflow-hidden rounded-lg border bg-white dark:bg-slate-900 ${
                  isCritical
                    ? "border-rose-300 ring-1 ring-rose-200 dark:border-rose-800 dark:ring-rose-900/50"
                    : "border-slate-200 dark:border-slate-800"
                }`}
              >
                <div className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <InitialAvatar name={h.customer_name || "CU"} size="md" />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          {isCritical && <AlertTriangle className="h-4 w-4 text-rose-600" />}
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            {h.customer_name || `Visit #${h.visit_id}`}
                          </span>
                          <StatusBadge value={h.priority} />
                          <StatusBadge value={h.status} />
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          Case #{h.id} · Visit #{h.visit_id} · {h.appliance?.replace(/_/g, " ") || "—"} ·{" "}
                          {new Date(h.created_at).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {h.run_id && (
                      <button
                        onClick={() => toggleExpand(h)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {expanded === h.id ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        Context
                      </button>
                    )}
                  </div>

                  <p className="mt-3 text-sm text-slate-700 dark:text-slate-200">{h.reason}</p>

                  {h.status === "open" ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        value={notes[h.id] || ""}
                        onChange={(e) => setNotes({ ...notes, [h.id]: e.target.value })}
                        placeholder="Operator resolution note…"
                        className="min-w-[220px] flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                      <select
                        value={actions[h.id] || "resolved"}
                        onChange={(e) => setActions({ ...actions, [h.id]: e.target.value })}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      >
                        <option value="resolved">Mark Resolved</option>
                        <option value="confirmed">Confirm Visit</option>
                        <option value="cancelled">Cancel Visit</option>
                      </select>
                      <button
                        onClick={() => resolve(h.id)}
                        className="rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                      >
                        Resolve
                      </button>
                    </div>
                  ) : (
                    <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                      Resolved ({h.resolved_at ? new Date(h.resolved_at).toLocaleString() : "—"}): {h.resolution_note}
                    </div>
                  )}
                </div>

                {expanded === h.id && (
                  <div className="grid grid-cols-1 gap-3 border-t border-slate-200 bg-slate-50 p-4 md:grid-cols-2 dark:border-slate-800 dark:bg-slate-950/50">
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Conversation Transcript
                      </div>
                      <div className="max-h-[180px] space-y-1.5 overflow-y-auto rounded border border-slate-200 bg-white p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                        {rs ? (
                          rs.messages.map((m, idx) => (
                            <div key={idx} className="border-b border-slate-100 pb-1 last:border-b-0 dark:border-slate-800">
                              <span className="font-semibold uppercase text-slate-400">{m.role} ({m.node}): </span>
                              <span className="text-slate-700 dark:text-slate-200">{m.content}</span>
                            </div>
                          ))
                        ) : (
                          <span className="text-slate-400">Loading run context…</span>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Extracted Details
                      </div>
                      {rs?.extracted_details ? (
                        <JsonViewer data={rs.extracted_details} maxHeight="180px" />
                      ) : (
                        <div className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-400 dark:border-slate-800 dark:bg-slate-900">
                          No structured details recorded.
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
