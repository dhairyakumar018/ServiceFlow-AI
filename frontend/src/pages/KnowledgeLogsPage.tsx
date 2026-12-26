import { useEffect, useState } from "react";
import { BookOpen, Search } from "lucide-react";
import { api } from "../api";
import { StatusBadge } from "../components/StatusBadge";

interface RagResponse {
  supported: boolean;
  answer: string;
  source_ids: string[];
  requires_handoff: boolean;
  reason: string;
  documents: Array<{ source_id: string; content: string; score: number }>;
}

export function KnowledgeLogsPage() {
  const [docs, setDocs] = useState<Array<{ id: string; content: string; metadata: Record<string, unknown> }>>([]);
  const [disclaimer, setDisclaimer] = useState("");
  const [embeddingMode, setEmbeddingMode] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<RagResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .knowledge()
      .then((d) => {
        setDocs(d.documents);
        setDisclaimer(d.mock_prices_disclaimer);
        setEmbeddingMode(d.embedding_mode);
      })
      .catch((e) => setError(e.message));
  }, []);

  async function runQuery(custom?: string) {
    const q = (custom ?? query).trim();
    if (!q) return;
    setError(null);
    setLoading(true);
    try {
      const res = await api.queryKnowledge(q);
      setResult(res);
      if (custom) setQuery(custom);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Query failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1300px] space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            Knowledge Base (ChromaDB RAG)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {disclaimer || "Fictional demonstration pricing only."} · Embeddings:{" "}
            <code className="font-mono">{embeddingMode || "—"}</code>
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* RAG Query Tester */}
        <div className="space-y-4 lg:col-span-7">
          <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-2 text-sm font-semibold text-slate-900 dark:text-white">Test Retrieval &amp; Evidence Gating</h2>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && runQuery()}
                  placeholder="Ask in English or Hindi (e.g. फ्रिज की इंस्पेक्शन फीस?)"
                  className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <button
                onClick={() => runQuery()}
                disabled={loading || !query.trim()}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
              >
                {loading ? "Querying…" : "Query"}
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {[
                "Standard inspection fee?",
                "फ्रिज की इंस्पेक्शन फीस कितनी है?",
                "How much will the repair cost?",
                "What is the warranty period?",
              ].map((sample) => (
                <button
                  key={sample}
                  onClick={() => runQuery(sample)}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {sample}
                </button>
              ))}
            </div>
            {error && (
              <div className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                {error}
              </div>
            )}
          </div>

          {result && (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge value={result.supported ? "confirmed" : "handoff_pending"} />
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {result.supported ? "Grounded in FAQ corpus" : "Insufficient evidence — escalated to human"}
                </span>
              </div>
              <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-100">{result.answer}</p>
              <p className="text-[11px] text-slate-500">{result.reason}</p>

              {result.documents.length > 0 && (
                <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Retrieved Chunks
                  </div>
                  {result.documents.map((doc) => (
                    <div
                      key={doc.source_id}
                      className="rounded-md border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-800/60"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-blue-700 dark:text-blue-400">{doc.source_id}</span>
                        <span className="font-mono text-[10.5px] text-slate-500">sim {doc.score.toFixed(3)}</span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                        <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.min(100, Math.round(doc.score * 100))}%` }} />
                      </div>
                      <p className="mt-1.5 text-slate-700 dark:text-slate-200">{doc.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Indexed FAQ Corpus */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <BookOpen className="h-4 w-4 text-blue-600" /> Indexed FAQ Corpus ({docs.length})
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {docs.map((d) => (
              <div key={d.id} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-400">{d.id}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    {String(d.metadata?.category || "general").replace(/_/g, " ")}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-200">{d.content}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
