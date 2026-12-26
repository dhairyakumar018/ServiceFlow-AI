import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Play, XCircle } from "lucide-react";
import { api, type CaseResult, type ValidationScenarioSpec } from "../api";
import { JsonViewer } from "../components/JsonViewer";

export function TestLabPage() {
  const [cases, setCases] = useState<ValidationScenarioSpec[]>([]);
  const [results, setResults] = useState<Record<number, CaseResult>>({});
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [running, setRunning] = useState<number | "all" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.testCases().then(setCases).catch((e) => setError(e.message));
  }, []);

  async function runOne(id: number) {
    setError(null);
    setRunning(id);
    try {
      const r = await api.runTestCase(id);
      setResults((prev) => ({ ...prev, [id]: r }));
      setExpanded((prev) => ({ ...prev, [id]: true }));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Test execution failed");
    } finally {
      setRunning(null);
    }
  }

  async function runAll() {
    setError(null);
    setRunning("all");
    try {
      for (const c of cases) {
        const r = await api.runTestCase(c.case_id);
        setResults((prev) => ({ ...prev, [c.case_id]: r }));
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Test execution failed");
    } finally {
      setRunning(null);
    }
  }

  const passedCount = Object.values(results).filter((r) => r.passed).length;
  const runCount = Object.keys(results).length;

  return (
    <div className="mx-auto max-w-[1250px] space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            Core Reliability Test Lab (8 Scenarios)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Executes real LangGraph runs against the isolated test PostgreSQL database. Results are never hardcoded.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {runCount > 0 && (
            <span className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {passedCount}/{runCount} passed
            </span>
          )}
          <button
            onClick={runAll}
            disabled={running !== null}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" /> {running === "all" ? "Running all 8…" : "Run All 8"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="space-y-2.5">
        {cases.map((c) => {
          const r = results[c.case_id];
          const isOpen = Boolean(expanded[c.case_id]);
          return (
            <div
              key={c.case_id}
              className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      S{c.case_id}
                    </span>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">{c.title}</span>
                    {r && (
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${
                          r.passed
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                        }`}
                      >
                        {r.passed ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                        {r.passed ? "PASS" : "FAIL"}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">Input: {c.input_summary}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">Expected: {c.expected}</div>
                </div>
                <div className="flex items-center gap-2">
                  {r && (
                    <button
                      onClick={() => setExpanded((prev) => ({ ...prev, [c.case_id]: !prev[c.case_id] }))}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                    >
                      {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      Details
                    </button>
                  )}
                  <button
                    onClick={() => runOne(c.case_id)}
                    disabled={running !== null}
                    className="rounded border border-blue-600 px-3 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-600 hover:text-white disabled:opacity-40 dark:text-blue-300"
                  >
                    {running === c.case_id ? "Running…" : "Run"}
                  </button>
                </div>
              </div>

              {r && isOpen && (
                <div className="grid grid-cols-1 gap-3 border-t border-slate-200 bg-slate-50 p-4 text-xs md:grid-cols-2 dark:border-slate-800 dark:bg-slate-950/50">
                  <div className="space-y-1.5">
                    <div>
                      <strong>Node:</strong> <code className="font-mono">{r.observed_node}</code> ·{" "}
                      <strong>Status:</strong> {r.observed_status} · <strong>Mode:</strong> {r.llm_mode}
                    </div>
                    <div>
                      <strong>Observed Reply:</strong>{" "}
                      <span className="text-slate-700 dark:text-slate-200">{r.observed_reply}</span>
                    </div>
                    {r.retrieved_source_ids.length > 0 && (
                      <div>
                        <strong>RAG Sources:</strong> {r.retrieved_source_ids.join(", ")}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="mb-1 font-semibold text-slate-600 dark:text-slate-300">Database Assertions</div>
                    <JsonViewer data={r.db_assertions} maxHeight="160px" />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
