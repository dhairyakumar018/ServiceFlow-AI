import { useEffect, useState } from "react";
import { api } from "../api";
import { StatusBadge } from "../components/StatusBadge";

export function KnowledgeLogsPage() {
  const [docs, setDocs] = useState<Array<{ id: string; content: string; metadata: Record<string, unknown> }>>([]);
  const [disclaimer, setDisclaimer] = useState("");
  const [query, setQuery] = useState("");
  const [ragResult, setRagResult] = useState<Record<string, unknown> | null>(null);
  const [decisions, setDecisions] = useState<Array<Record<string, unknown>>>([]);
  const [mongoOk, setMongoOk] = useState(true);
  const [handoffOnly, setHandoffOnly] = useState(false);

  useEffect(() => {
    api.knowledge().then((d) => {
      setDocs(d.documents);
      setDisclaimer(d.mock_prices_disclaimer);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    api.decisions(handoffOnly).then((d) => {
      setMongoOk(d.mongodb_available);
      setDecisions(d.decisions);
    }).catch(() => setMongoOk(false));
  }, [handoffOnly]);

  async function runQuery() {
    if (!query.trim()) return;
    const res = await api.queryKnowledge(query.trim());
    setRagResult(res as unknown as Record<string, unknown>);
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* Knowledge Base */}
      <div className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-navy-900">Knowledge Base (ChromaDB RAG)</h2>
          <p className="text-xs text-amber-700">{disclaimer || "Fictional mock prices only."}</p>
        </div>
        <div className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runQuery()}
            placeholder="Ask FAQ in English or Hindi (e.g. फ्रिज की इंस्पेक्शन फीस?)"
            className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
          <button onClick={runQuery} className="rounded-md bg-navy-800 px-4 py-2 text-sm font-medium text-white hover:bg-navy-700">
            Query
          </button>
        </div>
        {ragResult && (
          <pre className="max-h-[220px] overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
            {JSON.stringify(ragResult, null, 2)}
          </pre>
        )}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          {docs.map((d) => (
            <div key={d.id} className="border-b border-slate-100 pb-2 last:border-b-0 last:pb-0">
              <span className="text-xs font-semibold text-navy-800">{d.id}</span>
              <p className="text-sm text-slate-700">{d.content}</p>
            </div>
          ))}
        </div>
      </div>

      {/* MongoDB Decision Logs */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-semibold text-navy-900">MongoDB Decision Logs</h2>
            <p className="text-xs text-slate-500">
              {handoffOnly ? "Query: db.agent_decisions.find({human_handoff: true})" : "Collection: agent_decisions"}
            </p>
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
            <input type="checkbox" checked={handoffOnly} onChange={(e) => setHandoffOnly(e.target.checked)} />
            Handoffs only
          </label>
        </div>
        {!mongoOk && (
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            MongoDB is currently unavailable; PostgreSQL outbox retains unsynced logs for retry.
          </div>
        )}
        <div className="space-y-2">
          {decisions.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
              No decision documents logged yet.
            </div>
          ) : (
            decisions.map((doc, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusBadge value={String(doc.decision || "—")} />
                    {Boolean(doc.human_handoff) && <StatusBadge value="critical" />}
                  </div>
                  <span className="text-slate-400">Visit #{String(doc.visit_id)}</span>
                </div>
                <p className="mt-1.5 text-slate-700">{String(doc.reason || "")}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
