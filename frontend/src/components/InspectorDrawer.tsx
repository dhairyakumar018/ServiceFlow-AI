import { useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import type { RunLogs, RunState, TurnLatencyMetrics } from "../api";
import type { AudioActivityState, IvrWorkflowState } from "../lib/callMachine";
import type { MicDiagnostics } from "../lib/vadListener";
import { JsonViewer } from "./JsonViewer";
import { StatusBadge } from "./StatusBadge";

type InspectorTab = "json" | "decision" | "rag" | "graph" | "voice" | "db" | "trace";

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: "voice", label: "Voice Diagnostics" },
  { id: "json", label: "Structured JSON" },
  { id: "decision", label: "Decision" },
  { id: "rag", label: "RAG Evidence" },
  { id: "graph", label: "Graph Flow" },
  { id: "db", label: "DB Changes" },
  { id: "trace", label: "LangSmith" },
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

export interface VoiceDebugSnapshot {
  sessionId: string;
  ivrState: IvrWorkflowState;
  audioState: AudioActivityState;
  selectedLanguage: string | null;
  mic: MicDiagnostics;
  micLevel: number;
  lastPartial: string;
  lastFinal: string;
  lastBackendStatus: string;
  ttsProvider: string;
  ttsModel: string;
  ttsVoice: string;
  sttProvider: string;
  audioPlaybackStatus: string;
}

export function InspectorDrawer({
  run,
  logs,
  metrics,
  voiceDebug,
  open,
  onToggle,
}: {
  run: RunState | null;
  logs: RunLogs | null;
  metrics?: TurnLatencyMetrics | null;
  voiceDebug?: VoiceDebugSnapshot;
  open: boolean;
  onToggle: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("voice");

  return (
    <div className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <button
          onClick={onToggle}
          className="inline-flex shrink-0 items-center gap-2 text-xs font-semibold text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          Developer Inspector
          {voiceDebug && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {voiceDebug.ivrState} · {voiceDebug.audioState}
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

      {open && (
        <div className="max-h-[260px] overflow-y-auto border-t border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
          {tab === "voice" && voiceDebug ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <DiagCell label="Mic Permission" value={voiceDebug.mic.permission} />
                <DiagCell label="Track Status" value={voiceDebug.mic.trackStatus} />
                <DiagCell label="Recognition" value={voiceDebug.mic.recognitionActive ? "ACTIVE" : "stopped"} />
                <DiagCell label="Input Level" value={`${Math.round(voiceDebug.micLevel * 100)}%`} />
                <DiagCell label="IVR State" value={voiceDebug.ivrState} />
                <DiagCell label="Audio State" value={voiceDebug.audioState} />
                <DiagCell label="Selected Lang" value={voiceDebug.selectedLanguage || "pending"} />
                <DiagCell label="STT Lang" value={voiceDebug.mic.sttLanguage} />
                <DiagCell label="TTS Provider" value={voiceDebug.ttsProvider} />
                <DiagCell label="TTS Model" value={voiceDebug.ttsModel} />
                <DiagCell label="STT Provider" value={voiceDebug.sttProvider} />
                <DiagCell label="Playback" value={voiceDebug.audioPlaybackStatus} />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11px]">
                <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-500">Mic Device:</span> {voiceDebug.mic.deviceLabel}
                </div>
                <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-500">Last API:</span> {voiceDebug.lastBackendStatus || "—"}
                </div>
                <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-500">Partial:</span> {voiceDebug.lastPartial || "—"}
                </div>
                <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-500">Final:</span> {voiceDebug.lastFinal || "—"}
                </div>
              </div>
              {voiceDebug.mic.lastError && (
                <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  <strong>Mic/STT Error:</strong> {voiceDebug.mic.lastError}
                </div>
              )}
              {metrics && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <DiagCell label="STT Latency" value={`${metrics.stt_ms} ms`} />
                  <DiagCell label="Agent Latency" value={`${metrics.agent_ms} ms`} />
                  <DiagCell label="TTS Latency" value={metrics.cached ? "0 ms (cache)" : `${metrics.tts_ms} ms`} />
                  <DiagCell label="Total Turn" value={`${metrics.total_ms} ms`} />
                </div>
              )}
            </div>
          ) : !run ? (
            <p className="text-slate-400">Start a simulated call to inspect JSON, RAG citations, LangGraph transitions, and DB records.</p>
          ) : tab === "json" ? (
            run.extracted_details ? (
              <JsonViewer data={run.extracted_details} maxHeight="200px" />
            ) : (
              <p className="text-slate-400">No structured JSON extracted yet.</p>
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
              </div>
            ) : (
              <p className="text-slate-400">No scheduling decision executed yet.</p>
            )
          ) : tab === "rag" ? (
            run.retrieved_documents.length > 0 ? (
              <div className="space-y-2">
                {run.retrieved_documents.map((doc) => (
                  <div key={doc.source_id} className="rounded border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-800/50">
                    <div className="flex justify-between font-semibold text-slate-800 dark:text-slate-200">
                      <span>{doc.source_id}</span>
                      <span className="font-mono text-[10px] text-slate-500">sim {doc.score.toFixed(2)}</span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-300">{doc.content}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-400">No RAG retrieval triggered on this run.</p>
            )
          ) : tab === "graph" ? (
            <div className="space-y-2.5">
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
              <div className="text-[11px] text-slate-500">
                Thread: <code className="font-mono">{run.thread_id}</code> · Retries: {run.retry_count} · Clarifications: {run.clarification_count}
              </div>
            </div>
          ) : tab === "db" ? (
            logs ? (
              <JsonViewer
                data={{
                  postgres_call_responses: logs.postgres_call_responses.length,
                  mongodb_available: logs.mongodb_available,
                  mongodb_collections: Object.fromEntries(
                    Object.entries(logs.mongodb_logs || {}).map(([k, v]) => [k, v.length])
                  ),
                }}
                maxHeight="180px"
              />
            ) : (
              <p className="text-slate-400">Loading database audit records…</p>
            )
          ) : (
            <div className="space-y-2">
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                Trace ID: <code className="font-mono">{run.trace_id || "not captured"}</code>
              </div>
              {run.trace_url ? (
                <a
                  href={run.trace_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                >
                  Open LangSmith Trace <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <p className="text-slate-400">Enable `LANGSMITH_TRACING=true` on the backend to link traces here.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DiagCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-800/60">
      <div className="text-[9.5px] uppercase tracking-wider text-slate-400">{label}</div>
      <div className="truncate font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">{value}</div>
    </div>
  );
}
