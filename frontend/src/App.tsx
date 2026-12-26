import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Calendar,
  FlaskConical,
  PhoneCall,
} from "lucide-react";
import {
  api,
  type HandoffItem,
  type HealthInfo,
  type OverviewData,
  type SlotGridItem,
  type VisitItem,
  type WaitlistItem,
} from "./api";
import { HandoffsPage } from "./pages/HandoffsPage";
import { KnowledgeLogsPage } from "./pages/KnowledgeLogsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SchedulePage } from "./pages/SchedulePage";
import { SimulatorPage } from "./pages/SimulatorPage";
import { TestLabPage } from "./pages/TestLabPage";

type Tab = "overview" | "simulator" | "schedule" | "handoffs" | "testlab" | "knowledge";

const TABS: Array<{ id: Tab; label: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "simulator", label: "Call Simulator", icon: PhoneCall },
  { id: "schedule", label: "Schedule & Waitlist", icon: Calendar },
  { id: "handoffs", label: "Human Review", icon: AlertTriangle },
  { id: "testlab", label: "Test Lab (8 Cases)", icon: FlaskConical },
  { id: "knowledge", label: "RAG & Logs", icon: BookOpen },
];

export default function App() {
  const [tab, setTab] = useState<Tab>("overview");
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [visits, setVisits] = useState<VisitItem[]>([]);
  const [slots, setSlots] = useState<SlotGridItem[]>([]);
  const [visitDate, setVisitDate] = useState("");
  const [waitlist, setWaitlist] = useState<WaitlistItem[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffItem[]>([]);
  const [simVisitId, setSimVisitId] = useState<number | null>(null);
  const [connError, setConnError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [h, o, v, s, w, ho] = await Promise.all([
        api.health(),
        api.overview(),
        api.visits(),
        api.schedule(),
        api.waitlist(),
        api.handoffs(),
      ]);
      setHealth(h);
      setOverview(o);
      setVisits(v);
      setSlots(s.slots);
      setVisitDate(s.visit_date);
      setWaitlist(w);
      setHandoffs(ho);
      setConnError(null);
    } catch (e: unknown) {
      setConnError(e instanceof Error ? e.message : "Backend API unreachable");
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleResetSeed() {
    await api.seedReset();
    await loadAll();
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="border-b border-navy-700 bg-navy-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">ServiceFlow AI</h1>
            <p className="text-xs text-slate-300">Intelligent service operations, orchestrated by AI.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="rounded border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 font-semibold text-amber-200">
              SIMULATION MODE · SYNTHETIC DATA
            </span>
            <span className="rounded border border-slate-500/50 bg-navy-800 px-2.5 py-0.5 font-medium text-slate-200">
              LLM: {health?.llm_mode || "—"}
            </span>
          </div>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 sm:px-6">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                tab === id
                  ? "border-white text-white"
                  : "border-transparent text-slate-300 hover:border-slate-500 hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4" /> {label}
              {id === "handoffs" && (overview?.open_handoffs || 0) > 0 && (
                <span className="ml-1 rounded-full bg-rose-500 px-1.5 text-[10px] font-semibold text-white">
                  {overview?.open_handoffs}
                </span>
              )}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {connError && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            Could not load backend data: {connError}. Make sure FastAPI is running on port 8000 with PostgreSQL and MongoDB started.
          </div>
        )}

        {tab === "overview" && (
          <OverviewPage
            health={health}
            overview={overview}
            visits={visits}
            onRefresh={loadAll}
            onResetSeed={handleResetSeed}
            onStartSim={(vid) => {
              setSimVisitId(vid);
              setTab("simulator");
            }}
          />
        )}
        {tab === "simulator" && (
          <SimulatorPage visits={visits} initialVisitId={simVisitId} onDataChanged={loadAll} />
        )}
        {tab === "schedule" && (
          <SchedulePage visitDate={visitDate} slots={slots} waitlist={waitlist} onDataChanged={loadAll} />
        )}
        {tab === "handoffs" && <HandoffsPage handoffs={handoffs} onDataChanged={loadAll} />}
        {tab === "testlab" && <TestLabPage />}
        {tab === "knowledge" && <KnowledgeLogsPage />}
      </main>
    </div>
  );
}
