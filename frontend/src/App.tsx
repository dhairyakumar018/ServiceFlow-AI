import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  LayoutDashboard,
  Menu,
  Moon,
  PhoneCall,
  Settings,
  Sun,
  X,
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
import { AgentActivityPage } from "./pages/AgentActivityPage";
import { CallWorkspacePage, type VoicePrefs } from "./pages/CallWorkspacePage";
import { HandoffsPage } from "./pages/HandoffsPage";
import { KnowledgeLogsPage } from "./pages/KnowledgeLogsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SchedulePage } from "./pages/SchedulePage";
import { SettingsPage } from "./pages/SettingsPage";
import { TestLabPage } from "./pages/TestLabPage";

type RouteId =
  | "overview"
  | "workspace"
  | "schedule"
  | "handoffs"
  | "knowledge"
  | "activity"
  | "testlab"
  | "settings";

const NAV_ITEMS: Array<{ id: RouteId; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "workspace", label: "Call Workspace", icon: PhoneCall },
  { id: "schedule", label: "Schedule & Waitlist", icon: Calendar },
  { id: "handoffs", label: "Human Review", icon: AlertTriangle },
  { id: "knowledge", label: "Knowledge Base", icon: BookOpen },
  { id: "activity", label: "Agent Activity", icon: Activity },
  { id: "testlab", label: "Test Lab", icon: FlaskConical },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function App() {
  const [route, setRoute] = useState<RouteId>("workspace");
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>({
    autoSpeak: true,
    continuousListening: true,
    allowBargeIn: false,
    muted: false,
    dtmfEnabled: true,
    ringEnabled: true,
    volume: 1.0,
    speed: 1.0,
    silenceMs: 1100,
    energyThreshold: 0.04,
    ttsProvider: "auto",
    sttProvider: "auto",
    voiceId: "",
    language: "auto",
    micDeviceId: "",
  });

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [visits, setVisits] = useState<VisitItem[]>([]);
  const [slots, setSlots] = useState<SlotGridItem[]>([]);
  const [visitDate, setVisitDate] = useState("");
  const [waitlist, setWaitlist] = useState<WaitlistItem[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffItem[]>([]);
  const [selectedVisitId, setSelectedVisitId] = useState<number | null>(null);
  const [connError, setConnError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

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

  function navigate(id: RouteId) {
    setRoute(id);
    setMobileMenuOpen(false);
  }

  const activeLabel = NAV_ITEMS.find((n) => n.id === route)?.label || "ServiceFlow AI";

  const sidebarContent = (isCollapsed: boolean) => (
    <div className="flex h-full flex-col bg-[#0A1220] text-slate-300 border-r border-[#1A2942]">
      {/* Brand */}
      <div className={`flex h-[52px] items-center border-b border-[#1A2942] ${isCollapsed ? "justify-center px-2" : "justify-between px-4"}`}>
        <button onClick={() => navigate("overview")} className="flex items-center gap-2.5 text-left">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-blue-600 text-xs font-bold text-white">
            SF
          </div>
          {!isCollapsed && (
            <div className="leading-tight">
              <div className="text-[13.5px] font-semibold tracking-tight text-white">ServiceFlow AI</div>
              <div className="text-[10px] text-slate-400">Operations Platform</div>
            </div>
          )}
        </button>
        {mobileMenuOpen && (
          <button onClick={() => setMobileMenuOpen(false)} className="rounded p-1 text-slate-400 lg:hidden">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Nav Links */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = route === id;
          const badgeCount = id === "handoffs" ? overview?.open_handoffs || 0 : 0;
          return (
            <button
              key={id}
              onClick={() => navigate(id)}
              title={isCollapsed ? label : undefined}
              className={`group relative flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors ${
                isCollapsed ? "justify-center" : ""
              } ${
                active
                  ? "bg-[#182844] text-white"
                  : "text-slate-400 hover:bg-[#131F35] hover:text-slate-100"
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? "text-blue-400" : ""}`} />
              {!isCollapsed && <span className="truncate">{label}</span>}
              {badgeCount > 0 && (
                <span
                  className={`${
                    isCollapsed ? "absolute right-1.5 top-1.5 h-2 w-2 p-0" : "ml-auto rounded-full px-1.5 py-0.5 text-[10px]"
                  } rounded-full bg-rose-500 font-semibold text-white`}
                >
                  {isCollapsed ? "" : badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Collapse Toggle (Desktop) */}
      <div className="hidden border-t border-[#1A2942] p-2 lg:block">
        <button
          onClick={() => setCollapsed((c) => !c)}
          title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="flex w-full items-center justify-center rounded-md py-1.5 text-slate-400 hover:bg-[#131F35] hover:text-slate-200"
        >
          {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[#F6F8FB] dark:bg-[#090E1A]">
      {/* Desktop Sidebar */}
      <aside className={`hidden shrink-0 transition-all duration-200 lg:block ${collapsed ? "w-[64px]" : "w-[228px]"}`}>
        {sidebarContent(collapsed)}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 w-[236px]">{sidebarContent(false)}</div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact Top Bar */}
        <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="rounded border border-slate-200 p-1.5 text-slate-600 lg:hidden dark:border-slate-700 dark:text-slate-300"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">{activeLabel}</div>
            <span className="hidden text-xs text-slate-400 sm:inline">
              · {overview?.visit_date || health?.visit_date || "Tomorrow"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 sm:inline-flex dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-300">
              Simulation Mode
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10.5px] font-medium ${
                health?.status === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${health?.status === "ok" ? "bg-emerald-500" : "bg-amber-500"}`} />
              LLM: {health?.llm_mode || "offline"}
            </span>
            <button
              onClick={() => setDark((d) => !d)}
              title="Toggle light/dark theme"
              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </header>

        {/* Connection Banner */}
        {connError && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
            Backend connection issue: {connError}. Verify FastAPI and databases are running.
          </div>
        )}

        {/* Active Page */}
        <main className={`min-h-0 flex-1 ${route === "workspace" ? "overflow-hidden" : "overflow-y-auto"}`}>
          {route === "overview" && (
            <OverviewPage
              health={health}
              overview={overview}
              visits={visits}
              slots={slots}
              handoffs={handoffs}
              onRefresh={loadAll}
              onOpenCall={(vid) => {
                setSelectedVisitId(vid);
                navigate("workspace");
              }}
              onOpenReview={() => navigate("handoffs")}
            />
          )}
          {route === "workspace" && (
            <CallWorkspacePage
              visits={visits}
              initialVisitId={selectedVisitId}
              voicePrefs={voicePrefs}
              onToggleMute={() => setVoicePrefs((p) => ({ ...p, muted: !p.muted }))}
              onDataChanged={loadAll}
            />
          )}
          {route === "schedule" && (
            <SchedulePage visitDate={visitDate} slots={slots} waitlist={waitlist} onDataChanged={loadAll} />
          )}
          {route === "handoffs" && <HandoffsPage handoffs={handoffs} onDataChanged={loadAll} />}
          {route === "knowledge" && <KnowledgeLogsPage />}
          {route === "activity" && <AgentActivityPage />}
          {route === "testlab" && <TestLabPage />}
          {route === "settings" && (
            <SettingsPage
              dark={dark}
              onToggleDark={() => setDark((d) => !d)}
              voicePrefs={voicePrefs}
              onChangeVoicePrefs={setVoicePrefs}
              health={health}
              onDataChanged={loadAll}
            />
          )}
        </main>
      </div>
    </div>
  );
}
