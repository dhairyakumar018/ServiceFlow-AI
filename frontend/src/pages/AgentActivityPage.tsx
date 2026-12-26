import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { api, type RunLogs, type RunSummary } from "../api";
import { JsonViewer } from "../components/JsonViewer";
import { StatusBadge } from "../components/StatusBadge";

export function AgentActivityPage() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [decisions, setDecisions] = useState<Array<Record<string, unknown>>>([]);
  const [mongoOk, setMongoOk] = useState(true);
  const [handoffOnly, setHandoffOnly] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [logs, setLogs] = useState<RunLogs | null>(null);

  function loadAll() {
    api.runs(40).then(setRuns).catch(() => {});
    api
      .decisions(handoffOnly)
      .then((d) => {
        setMongoOk(d.mongodb_available);
        setDecisions(d.decisions);
      })
      .catch(() => setMongoOk(false));
  }

  useEffect(() => {
    loadAll();
  }, [handoffOnly]);

  useEffect(() => {
    if (!selectedRunId) {
      setLogs(null);
      return;
    }
    api.runLogs(selectedRunId).then(setLogs).catch(() => {});
  }, [selectedRunId]);

  return (
    <div className="mx-auto max-w-[1400px] space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            Agent Activity &amp; Observability
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Real execution history from PostgreSQL `graph_runs` and MongoDB `agent_decisions`.
          </p>
        </div>
        <button
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Runs Timeline */}
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900 dark:border-slate-800 dark:text-white">
            Graph Runs ({runs.length})
          </div>
          <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {runs.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-400">No execution runs recorded yet.</p>
            ) : (
              runs.map((r) => (
                <button
                  key={r.run_id}
                  onClick={() => setSelectedRunId(r.run_id)}
                  className={`flex w-full items-start justify-between gap-2 px-4 py-3 text-left text-xs transition-colors ${
                    selectedRunId === r.run_id
                      ? "bg-blue-50 dark:bg-blue-950/35"
                      : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <code className="font-mono font-semibold text-slate-900 dark:text-white">{r.run_id}</code>
                      <StatusBadge value={r.status} />
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Visit #{r.visit_id} · Node: <code>{r.current_node}</code> · {new Date(r.updated_at).toLocaleString()}
                    </div>
                  </div>
                  {r.trace_url && (
                    <a
                      href={r.trace_url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="rounded border border-slate-200 p-1 text-blue-600 hover:bg-blue-50 dark:border-slate-700"
                      title="Open LangSmith trace"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </button>
              ))
            )}
          </div>
        </div>

        {/* Selected Run Logs / MongoDB Decisions */}
        <div className="space-y-4 lg:col-span-7">
          {selectedRunId && logs && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Audit Log for <code>{selectedRunId}</code>
                </h2>
                <span className="text-[11px] text-slate-500">
                  PG events: {logs.postgres_call_responses.length} · MongoDB: {logs.mongodb_available ? "OK" : "Unavailable"}
                </span>
              </div>
              <JsonViewer data={logs} maxHeight="220px" />
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">MongoDB Decision Log</h2>
                <p className="font-mono text-[10.5px] text-slate-400">
                  {handoffOnly ? "db.agent_decisions.find({ human_handoff: true })" : "db.agent_decisions.find({})"}
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={handoffOnly}
                  onChange={(e) => setHandoffOnly(e.target.checked)}
                />
                Escalated only
              </label>
            </div>
            {!mongoOk && (
              <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                MongoDB is currently unavailable; PostgreSQL outbox retains pending events for retry.
              </div>
            )}
            {decisions.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">No decision documents found.</p>
            ) : (
              <div className="max-h-[340px] space-y-2 overflow-y-auto">
                {decisions.map((doc, idx) => (
                  <div
                    key={idx}
                    className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/50"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <StatusBadge value={String(doc.decision || "—")} />
                        {Boolean(doc.human_handoff) && <StatusBadge value="critical" />}
                      </div>
                      <span className="font-mono text-[10.5px] text-slate-400">
                        Visit #{String(doc.visit_id)} · {String(doc.llm_mode || "—")}
                      </span>
                    </div>
                    <p className="mt-1.5 text-slate-700 dark:text-slate-200">{String(doc.reason || "")}</p>
                    {Array.isArray(doc.rag_source_ids) && doc.rag_source_ids.length > 0 && (
                      <div className="mt-1 text-[10.5px] text-blue-600 dark:text-blue-400">
                        Sources: {doc.rag_source_ids.join(", ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
