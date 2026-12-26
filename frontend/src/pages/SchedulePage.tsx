import { useState } from "react";
import { api, type SlotGridItem, type WaitlistItem } from "../api";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  visitDate: string;
  slots: SlotGridItem[];
  waitlist: WaitlistItem[];
  onDataChanged: () => void;
}

export function SchedulePage({ visitDate, slots, waitlist, onDataChanged }: Props) {
  const [msg, setMsg] = useState<string | null>(null);
  const techNames = Array.from(new Set(slots.map((s) => s.technician)));
  const windows = Array.from(new Set(slots.map((s) => `${s.start_time}-${s.end_time}`))).sort();

  async function respondWaitlist(id: number, accepted: boolean) {
    setMsg(null);
    try {
      const res = (await api.respondWaitlist(id, accepted)) as { reason?: string };
      setMsg(res.reason || "Waitlist updated.");
      onDataChanged();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Failed to update waitlist");
    }
  }

  return (
    <div className="mx-auto max-w-[1400px] space-y-5 p-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
          Technician Dispatch Calendar ({visitDate})
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Backed by PostgreSQL row locking, savepoint atomic rescheduling, and partial unique indexes preventing double booking.
        </p>
      </div>

      {/* Calendar Matrix */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full min-w-[820px] text-left text-xs">
          <thead className="bg-slate-50 text-[10.5px] font-medium uppercase tracking-wider text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
            <tr>
              <th className="w-52 px-4 py-3">Technician &amp; Skills</th>
              {windows.map((w) => (
                <th key={w} className="px-3 py-3 font-mono">{w}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {techNames.map((tech) => {
              const techSlots = slots.filter((s) => s.technician === tech);
              const skills = techSlots[0]?.skills || [];
              return (
                <tr key={tech} className="align-top">
                  <td className="bg-slate-50/70 px-4 py-3 dark:bg-slate-800/30">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">{tech}</div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {skills.map((sk) => (
                        <span
                          key={sk}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {sk.replace(/_/g, " ")}
                        </span>
                      ))}
                    </div>
                  </td>
                  {windows.map((w) => {
                    const s = techSlots.find((ts) => `${ts.start_time}-${ts.end_time}` === w);
                    if (!s) return <td key={w} className="px-3 py-3 text-slate-300">—</td>;
                    if (!s.occupied || !s.booking) {
                      return (
                        <td key={w} className="px-2.5 py-2.5">
                          <div className="flex h-full min-h-[86px] flex-col justify-center rounded-md border border-dashed border-emerald-300 bg-emerald-50/50 p-2.5 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/25 dark:text-emerald-300">
                            <span className="font-semibold">Available</span>
                            <span className="font-mono text-[10px] opacity-80">Slot #{s.slot_id}</span>
                          </div>
                        </td>
                      );
                    }
                    const b = s.booking;
                    return (
                      <td key={w} className="px-2.5 py-2.5">
                        <div className="min-h-[86px] rounded-md border border-slate-200 bg-white p-2.5 shadow-xs dark:border-slate-700 dark:bg-slate-800/70">
                          <div className="flex items-start justify-between gap-1">
                            <span className="font-semibold text-slate-900 dark:text-white">{b.customer}</span>
                            <StatusBadge value={b.status} />
                          </div>
                          <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                            {b.appliance.replace(/_/g, " ")}
                          </div>
                          {b.problem && (
                            <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">{b.problem}</div>
                          )}
                          <div className="mt-2 border-t border-slate-100 pt-1 text-[10px] leading-snug text-slate-500 dark:border-slate-700 dark:text-slate-400">
                            {b.reason}
                          </div>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Waitlist */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Waitlist Queue ({waitlist.length})</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Freed slots are offered in priority order and booked only after customer acceptance.
            </p>
          </div>
          {msg && (
            <span className="rounded bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              {msg}
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[10.5px] font-medium uppercase tracking-wider text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Priority</th>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Appliance</th>
                <th className="px-4 py-2.5">Preferred Window</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Offer Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {waitlist.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-800 dark:text-slate-200">P{w.priority}</td>
                  <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{w.customer_name}</td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{w.appliance.replace(/_/g, " ")}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-300">{w.preferred_slot || "Any"}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge value={w.status} />
                    {w.offered_slot_id && <span className="ml-1.5 font-mono text-[10.5px] text-slate-400">Slot #{w.offered_slot_id}</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {w.status === "offered" ? (
                      <div className="inline-flex gap-1.5">
                        <button
                          onClick={() => respondWaitlist(w.id, true)}
                          className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                        >
                          Accept
                        </button>
                        <button
                          onClick={() => respondWaitlist(w.id, false)}
                          className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                        >
                          Decline
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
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
