import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { api, type CaseResult, type ValidationScenarioSpec } from "../api";

export function TestLabPage() {
  const [cases, setCases] = useState<ValidationScenarioSpec[]>([]);
  const [results, setResults] = useState<Record<number, CaseResult>>({});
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
      setError(e instanceof Error ? e.message : "Test run failed");
    } finally {
      setRunning(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-navy-900">Core Validation Scenarios (8 Cases)</h2>
          <p className="text-sm text-slate-600">
            Executes real LangGraph runs against the isolated test PostgreSQL database (no hardcoded pass badges).
          </p>
        </div>
        <button
          onClick={runAll}
          disabled={running !== null}
          className="inline-flex items-center gap-1.5 rounded-md bg-navy-800 px-4 py-2 text-sm font-medium text-white hover:bg-navy-700 disabled:opacity-50"
        >
          <Play className="h-4 w-4" /> {running === "all" ? "Running all 8…" : "Run All 8 Cases"}
        </button>
      </div>
      {error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>}

      <div className="space-y-3">
        {cases.map((c) => {
          const r = results[c.case_id];
          return (
            <div key={c.case_id} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-navy-800">Case {c.case_id}</span>
                    <span className="font-semibold text-navy-900">{c.title}</span>
                    {r && (
                      <span className={`rounded px-2 py-0.5 text-xs font-semibold ${r.passed ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                        {r.passed ? "PASS" : "FAIL"}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">Input: {c.input_summary}</div>
                  <div className="mt-0.5 text-xs text-slate-700">Expected: {c.expected}</div>
                </div>
                <button
                  onClick={() => runOne(c.case_id)}
                  disabled={running !== null}
                  className="rounded border border-navy-600 px-3 py-1 text-xs font-medium text-navy-800 hover:bg-navy-900 hover:text-white disabled:opacity-40"
                >
                  {running === c.case_id ? "Running…" : "Run Case"}
                </button>
              </div>
              {r && (
                <div className="mt-3 grid grid-cols-1 gap-2 rounded bg-slate-50 p-3 text-xs md:grid-cols-2">
                  <div>
                    <div><strong>Node:</strong> <code>{r.observed_node}</code> · <strong>Status:</strong> {r.observed_status} · <strong>Mode:</strong> {r.llm_mode}</div>
                    <div className="mt-1"><strong>Observed Reply:</strong> {r.observed_reply}</div>
                    {r.retrieved_source_ids.length > 0 && (
                      <div className="mt-1"><strong>RAG Sources:</strong> {r.retrieved_source_ids.join(", ")}</div>
                    )}
                  </div>
                  <div>
                    <strong>DB Assertions:</strong>
                    <pre className="mt-1 overflow-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">
                      {JSON.stringify(r.db_assertions, null, 2)}
                    </pre>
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
