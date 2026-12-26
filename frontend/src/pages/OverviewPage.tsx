import { RefreshCw, ArrowRight } from "lucide-react";
import type { HandoffItem, HealthInfo, OverviewData, SlotGridItem, VisitItem } from "../api";
import { InitialAvatar, StatusBadge } from "../components/StatusBadge";

interface Props {
  health: HealthInfo | null;
  overview: OverviewData | null;
  visits: VisitItem[];
  slots: SlotGridItem[];
  handoffs: HandoffItem[];
  onRefresh: () => void;
  onOpenCall: (visitId: number) => void;
  onOpenReview: () => void;
}

const STATUS_BAR_COLORS: Record<string, string> = {
  confirmed: "bg-emerald-500",
  rescheduled: "bg-blue-500",
  scheduled: "bg-slate-400",
  retry_pending: "bg-amber-500",
  handoff_pending: "bg-orange-500",
  cancelled: "bg-rose-500",
  opted_out: "bg-slate-700",
};

export function OverviewPage({
  health,
  overview,
  visits,
  slots,
  handoffs,
  onRefresh,
  onOpenCall,
  onOpenReview,
}: Props) {
  const byStatus = overview?.by_status || {};
  const total = Math.max(1, overview?.total_visits || visits.length || 1);

  const kpis = [
    { label: "Total Visits", value: overview?.total_visits ?? "—", sub: `Date: ${overview?.visit_date || "—"}` },
    { label: "Confirmed", value: byStatus.confirmed ?? 0, sub: "Slots locked" },
    { label: "Rescheduled", value: byStatus.rescheduled ?? 0, sub: "Moved atomically" },
    { label: "Cancelled", value: byStatus.cancelled ?? 0, sub: "Slots released" },
    { label: "Unanswered", value: byStatus.retry_pending ?? 0, sub: "Retained + retry" },
    { label: "Escalations", value: overview?.open_handoffs ?? 0, sub: "Human review" },
    { label: "Waitlist Active", value: overview?.waitlist_active ?? 0, sub: "Awaiting offer/accept" },
  ];

  // Technician utilization computed strictly from real slot grid
  const techMap = new Map<string, { total: number; occupied: number; skills: string[] }>();
  for (const s of slots) {
    const entry = techMap.get(s.technician) || { total: 0, occupied: 0, skills: s.skills };
    entry.total += 1;
    if (s.occupied) entry.occupied += 1;
    techMap.set(s.technician, entry);
  }
  const techRows = Array.from(techMap.entries());
  const openHandoffs = handoffs.filter((h) => h.status === "open").slice(0, 4);

  return (
    <div className="mx-auto max-w-[1400px] space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            Operations Overview
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Live synthetic dispatch metrics from PostgreSQL, MongoDB, and ChromaDB.
          </p>
        </div>
        <button
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {kpis.map((k) => (
          <div
            key={k.label}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-3 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{k.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-white">
              {k.value}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-400">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Distribution + Technician Utilization + Service Health */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Status Distribution */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Appointment Status Distribution</h2>
          <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            {Object.entries(byStatus).map(([status, count]) => (
              <div
                key={status}
                title={`${status}: ${count}`}
                style={{ width: `${(count / total) * 100}%` }}
                className={STATUS_BAR_COLORS[status] || "bg-slate-400"}
              />
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            {Object.entries(byStatus).length === 0 ? (
              <span className="text-slate-400">No visits loaded yet.</span>
            ) : (
              Object.entries(byStatus).map(([status, count]) => (
                <div key={status} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-800/60">
                  <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <span className={`h-2 w-2 rounded-full ${STATUS_BAR_COLORS[status] || "bg-slate-400"}`} />
                    {status.replace(/_/g, " ")}
                  </span>
                  <span className="font-semibold tabular-nums text-slate-900 dark:text-white">{count}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Technician Utilization */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Technician Utilization</h2>
          <div className="mt-3 space-y-3">
            {techRows.length === 0 ? (
              <p className="text-xs text-slate-400">No technician slots available.</p>
            ) : (
              techRows.map(([name, info]) => {
                const pct = info.total ? Math.round((info.occupied / info.total) * 100) : 0;
                return (
                  <div key={name}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800 dark:text-slate-200">{name}</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {info.occupied}/{info.total} slots ({pct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Agent & Infrastructure Health */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-3 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">System Health</h2>
          <div className="mt-3 space-y-2.5 text-xs">
            <HealthRow name="PostgreSQL" ok={Boolean(health?.services.postgres.ok)} detail={health?.services.postgres.detail || "—"} />
            <HealthRow name="MongoDB" ok={Boolean(health?.services.mongodb.ok)} detail={health?.services.mongodb.detail || "—"} />
            <HealthRow
              name="ChromaDB RAG"
              ok={Boolean(health?.services.chromadb.ok)}
              detail={`${health?.services.chromadb.faq_entries ?? 0} FAQs`}
            />
            <HealthRow
              name="LLM Runtime"
              ok={Boolean(health)}
              detail={`${health?.llm_mode || "—"} · trace ${health?.langsmith_enabled ? "ON" : "OFF"}`}
            />
          </div>
        </div>
      </div>

      {/* Bottom Split: Recent Appointments + Recent Escalations */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900 dark:border-slate-800 dark:text-white">
            Tomorrow&apos;s Appointments ({visits.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10.5px] font-medium uppercase tracking-wider text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">Customer</th>
                  <th className="px-4 py-2.5">Appliance</th>
                  <th className="px-4 py-2.5">Slot</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visits.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <InitialAvatar name={v.customer_name} size="sm" />
                        <div>
                          <div className="font-medium text-slate-900 dark:text-slate-100">{v.customer_name}</div>
                          <div className="text-[10.5px] text-slate-400">Lang: {v.language}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{v.appliance.replace(/_/g, " ")}</td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                      {v.slot ? `${v.slot.technician} · ${v.slot.start_time}–${v.slot.end_time}` : "—"}
                    </td>
                    <td className="px-4 py-2.5"><StatusBadge value={v.status} /></td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        onClick={() => onOpenCall(v.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-500 hover:text-blue-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        Open <ArrowRight className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Open Human Escalations</h2>
            <button onClick={onOpenReview} className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400">
              View all
            </button>
          </div>
          {openHandoffs.length === 0 ? (
            <p className="rounded-md border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400 dark:border-slate-700">
              No open escalations right now.
            </p>
          ) : (
            <div className="space-y-2.5">
              {openHandoffs.map((h) => (
                <div
                  key={h.id}
                  className={`rounded-md border p-2.5 text-xs ${
                    h.priority === "critical"
                      ? "border-rose-300 bg-rose-50/70 dark:border-rose-800 dark:bg-rose-950/30"
                      : "border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {h.customer_name || `Visit #${h.visit_id}`}
                    </span>
                    <StatusBadge value={h.priority} />
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-slate-600 dark:text-slate-300">{h.reason}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function HealthRow({ name, ok, detail }: { name: string; ok: boolean; detail: string }) {
  return (
    <div className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
        <span className="font-medium text-slate-700 dark:text-slate-200">{name}</span>
      </div>
      <span className="max-w-[115px] truncate text-[10.5px] text-slate-500 dark:text-slate-400">{detail}</span>
    </div>
  );
}
