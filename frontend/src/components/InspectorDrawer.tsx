import { useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import type { RunLogs, RunState, TurnLatencyMetrics } from "../api";
import { JsonViewer } from "./JsonViewer";
import { StatusBadge } from "./StatusBadge";

type InspectorTab = "json" | "decision" | "rag" | "graph" | "db" | "trace";

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: "json", label: "Structured JSON" },
  { id: "decision", label: "Decision" },
  { id: "rag", label: "RAG Evidence" },
  { id: "graph", label: "Graph Flow" },
  { id: "db", label: "DB Changes" },
  { id: "trace", label: "LangSmith Trace" },
];

const GRAPH_NODES = [
  "calling",
  "validation",
  "retry",
  "detail",
  "safety_check",
  "rag",
  "clarify",
  "decision_agent",
  "opt_out",
  "handoff",
  "persist",
];

export function InspectorDrawer({
  run,
  logs,
  metrics,
  open,
  onToggle,
}: {
  run: RunState | null;
  logs: RunLogs | null;
  metrics?: TurnLatencyMetrics | null;
  open: boolean;
  onToggle: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("json");

  return (
    <div className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* Drawer Header */}
      <div className="flex items-center justify-between px-4 py-2">
        <button
          onClick={onToggle}
          className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          Developer Inspector
          {run && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {run.current_node} · {run.llm_mode}
            </span>
          )}
        </button>

        {open && (
          <div className="flex gap-1 overflow-x-auto">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  tab === t.id
                    ? "bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
                    : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Drawer Content */}
      {open && (
        <div className="max-h-[250px] overflow-y-auto border-t border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
          {!run ? (
            <p className="text-slate-400">Start a simulated call to inspect structured JSON, RAG citations, LangGraph transitions, and database writes.</p>
          ) : tab === "json" ? (
            run.extracted_details ? (
              <JsonViewer data={run.extracted_details} maxHeight="195px" />
            ) : (
              <p className="text-slate-400">No structured JSON extracted in this run yet. Send a customer message in English, Hindi, or Hinglish.</p>
            )
          ) : tab === "decision" ? (
            run.decision ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge value={String(run.decision.decision || "unknown")} />
                  {run.human_handoff && <StatusBadge value={String(run.decision.handoff_priority || "handoff")} />}
                  {run.do_not_call && <StatusBadge value="opted_out" />}
                </div>
                <p className="text-sm text-slate-800 dark:text-slate-200">{String(run.decision.reason || "")}</p>
                <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <div>Previous slot: <span className="text-slate-700 dark:text-slate-300">{String(run.decision.previous_slot || "—")}</span></div>
                  <div>New slot: <span className="text-slate-700 dark:text-slate-300">{String(run.decision.new_slot || "—")}</span></div>
                </div>
              </div>
            ) : (
              <p className="text-slate-400">No scheduling decision executed yet.</p>
            )
          ) : tab === "rag" ? (
            run.retrieved_documents.length > 0 ? (
              <div className="space-y-2">
                {run.retrieved_documents.map((doc) => (
                  <div key={doc.source_id} className="rounded border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                    <div className="flex items-center justify-between font-semibold text-slate-800 dark:text-slate-200">
                      <span>{doc.source_id}</span>
                      <span className="font-mono text-[10px] text-slate-500">cosine sim {doc.score.toFixed(2)}</span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-300">{doc.content}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-400">No RAG retrieval triggered on this run.</p>
            )
          ) : tab === "graph" ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {GRAPH_NODES.map((node) => {
                  const visited = run.messages.some((m) => m.node === node);
                  const active = run.current_node === node;
                  return (
                    <span
                      key={node}
                      className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                        active
                          ? "border-blue-600 bg-blue-600 text-white"
                          : visited
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-500"
                      }`}
                    >
                      {node}
                    </span>
                  );
                })}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Thread: <code className="text-slate-700 dark:text-slate-300">{run.thread_id}</code> · Retries: {run.retry_count} · Clarifications: {run.clarification_count}
              </div>
              {metrics && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <MetricPill label="STT" value={`${metrics.stt_ms} ms`} />
                  <MetricPill label="Agent" value={`${metrics.agent_ms} ms`} />
                  <MetricPill label={`TTS (${metrics.tts_provider || "auto"})`} value={metrics.cached ? "0 ms (cache)" : `${metrics.tts_ms} ms`} />
                  <MetricPill label="Total" value={`${metrics.total_ms} ms`} />
                </div>
              )}
            </div>
          ) : tab === "db" ? (
            logs ? (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  PostgreSQL `call_responses`: {logs.postgres_call_responses.length} · MongoDB synced:{" "}
                  {logs.mongodb_available ? "Connected" : "Unavailable (outbox retained)"}
                </div>
                <JsonViewer
                  data={{
                    postgres_call_responses: logs.postgres_call_responses,
                    mongodb_collections: Object.fromEntries(
                      Object.entries(logs.mongodb_logs || {}).map(([k, v]) => [k, v.length])
                    ),
                  }}
                  maxHeight="160px"
                />
              </div>
            ) : (
              <p className="text-slate-400">Loading persisted database audit records…</p>
            )
          ) : (
            <div className="space-y-2">
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                Trace ID: <code className="font-mono">{run.trace_id || "not captured (mock / tracing off)"}</code>
              </div>
              {run.trace_url ? (
                <a
                  href={run.trace_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  Open LangSmith Trace <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <p className="text-slate-400">
                  Configure <code>LANGSMITH_TRACING=true</code> and <code>LANGSMITH_API_KEY</code> on the backend server to link live execution traces here.
                </p>
              )}
              {run.errors.length > 0 && (
                <div className="rounded border border-rose-200 bg-rose-50 p-2 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  <strong>Errors:</strong> {run.errors.join(" | ")}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MetricPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/60">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-100">{value}</div>
    </div>
  );
}
