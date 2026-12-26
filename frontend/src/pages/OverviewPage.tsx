import { RefreshCw } from "lucide-react";
import type { HealthInfo, OverviewData, VisitItem } from "../api";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  health: HealthInfo | null;
  overview: OverviewData | null;
  visits: VisitItem[];
  onRefresh: () => void;
  onStartSim: (visitId: number) => void;
  onResetSeed: () => void;
}

export function OverviewPage({ health, overview, visits, onRefresh, onStartSim, onResetSeed }: Props) {
  const stats = [
    { label: "Booked Visits (Tomorrow)", value: overview?.total_visits ?? "—" },
    { label: "Technicians Active", value: overview?.technicians ?? "—" },
    { label: "Open Slots", value: overview?.open_slots ?? "—" },
    { label: "Waitlisted Customers", value: overview?.waitlist_active ?? "—" },
    { label: "Open Human Handoffs", value: overview?.open_handoffs ?? "—" },
    { label: "Opted-Out (Do Not Call)", value: overview?.opted_out_customers ?? "—" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-navy-900">Tomorrow&apos;s Operations Overview</h2>
          <p className="text-sm text-slate-600">
            Visit date: <span className="font-medium">{overview?.visit_date || "—"}</span> · Live counts from PostgreSQL
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            onClick={onResetSeed}
            className="rounded-md border border-navy-700 bg-navy-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-navy-700"
          >
            Reset Demo Seed
          </button>
        </div>
      </div>

      {/* Stat Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium text-slate-500">{s.label}</div>
            <div className="mt-1 text-2xl font-semibold text-navy-900">{s.value}</div>
          </div>
        ))}
      </div>

      {/* Service Health */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <ServiceCard name="PostgreSQL" ok={Boolean(health?.services.postgres.ok)} detail={health?.services.postgres.detail || "—"} />
        <ServiceCard name="MongoDB" ok={Boolean(health?.services.mongodb.ok)} detail={health?.services.mongodb.detail || "—"} />
        <ServiceCard
          name="ChromaDB RAG"
          ok={Boolean(health?.services.chromadb.ok)}
          detail={`${health?.services.chromadb.faq_entries ?? 0} FAQs · ${health?.services.chromadb.embedding_mode || "—"}`}
        />
        <ServiceCard
          name="LLM & LangSmith"
          ok={Boolean(health)}
          detail={`${health?.llm_mode || "—"} · trace: ${health?.langsmith_enabled ? "ON" : "OFF"}`}
        />
      </div>

      {/* Visits table */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-navy-900">Visits Queue ({visits.length})</h3>
          {overview && overview.pending_outbox_events > 0 && (
            <span className="text-xs text-amber-700 font-medium">
              {overview.pending_outbox_events} outbox event(s) pending MongoDB sync
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Appliance</th>
                <th className="px-4 py-2.5">Technician & Slot</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Consent</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visits.map((v) => (
                <tr key={v.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{v.customer_name}</div>
                    <div className="text-xs text-slate-500">Lang: {v.language} · #{v.id}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="text-slate-800">{v.appliance.replace(/_/g, " ")}</div>
                    <div className="text-xs text-slate-500">{v.problem_summary || "—"}</div>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">
                    {v.slot ? (
                      <>
                        <div className="font-medium text-slate-900">{v.slot.technician}</div>
                        <div>{v.slot.start_time}–{v.slot.end_time}</div>
                      </>
                    ) : (
                      <span className="text-slate-400 italic">No active slot</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5"><StatusBadge value={v.status} /></td>
                  <td className="px-4 py-2.5">
                    {v.do_not_call ? (
                      <StatusBadge value="opted_out" />
                    ) : (
                      <span className="text-xs text-emerald-700">Allowed</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => onStartSim(v.id)}
                      className="rounded border border-navy-600 px-2.5 py-1 text-xs font-medium text-navy-800 hover:bg-navy-900 hover:text-white"
                    >
                      Simulate Call
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ServiceCard({ name, ok, detail }: { name: string; ok: boolean; detail: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <span className={`h-2.5 w-2.5 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
      <div className="min-w-0">
        <div className="text-sm font-medium text-navy-900">{name}</div>
        <div className="truncate text-xs text-slate-500">{detail}</div>
      </div>
    </div>
  );
}
