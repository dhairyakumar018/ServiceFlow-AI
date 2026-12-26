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
      const res = await api.respondWaitlist(id, accepted) as { reason?: string };
      setMsg(res.reason || "Waitlist updated.");
      onDataChanged();
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Failed to update waitlist");
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-navy-900">Technician Schedule ({visitDate})</h2>
        <p className="text-sm text-slate-600">
          PostgreSQL partial unique indexes prevent double-booking any active technician slot.
        </p>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[780px] text-left text-sm">
          <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-4 py-3 w-48">Technician / Skills</th>
              {windows.map((w) => (
                <th key={w} className="px-3 py-3">{w}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {techNames.map((tech) => {
              const techSlots = slots.filter((s) => s.technician === tech);
              const skills = techSlots[0]?.skills || [];
              return (
                <tr key={tech} className="align-top">
                  <td className="px-4 py-3 bg-slate-50/60">
                    <div className="font-semibold text-navy-900">{tech}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {skills.map((sk) => (
                        <span key={sk} className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] text-slate-700">
                          {sk.replace(/_/g, " ")}
                        </span>
                      ))}
                    </div>
                  </td>
                  {windows.map((w) => {
                    const s = techSlots.find((ts) => `${ts.start_time}-${ts.end_time}` === w);
                    if (!s) return <td key={w} className="px-3 py-3 text-xs text-slate-300">—</td>;
                    if (!s.occupied || !s.booking) {
                      return (
                        <td key={w} className="px-3 py-3">
                          <div className="rounded-md border border-dashed border-emerald-300 bg-emerald-50/50 p-2.5 text-xs text-emerald-700">
                            <div className="font-medium">Open slot</div>
                            <div className="text-[11px] opacity-80">Slot #{s.slot_id}</div>
                          </div>
                        </td>
                      );
                    }
                    const b = s.booking;
                    return (
                      <td key={w} className="px-3 py-3">
                        <div className="rounded-md border border-slate-200 bg-white p-2.5 text-xs shadow-xs">
                          <div className="flex items-start justify-between gap-1">
                            <span className="font-semibold text-navy-900">{b.customer}</span>
                            <StatusBadge value={b.status} />
                          </div>
                          <div className="mt-1 text-slate-600">{b.appliance.replace(/_/g, " ")}</div>
                          {b.problem && <div className="text-[11px] text-slate-500 truncate">{b.problem}</div>}
                          <div className="mt-1.5 border-t border-slate-100 pt-1 text-[10px] text-slate-500">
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
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-navy-900">Waitlist ({waitlist.length}) — Offered After Cancellation, Booked After Acceptance</h3>
          {msg && <p className="mt-1 text-xs text-blue-700">{msg}</p>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Priority</th>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Appliance</th>
                <th className="px-4 py-2.5">Preferred Slot</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Offer Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {waitlist.map((w) => (
                <tr key={w.id}>
                  <td className="px-4 py-2.5 font-medium">P{w.priority}</td>
                  <td className="px-4 py-2.5">{w.customer_name}</td>
                  <td className="px-4 py-2.5 text-slate-600">{w.appliance.replace(/_/g, " ")}</td>
                  <td className="px-4 py-2.5 text-slate-600">{w.preferred_slot || "Any"}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge value={w.status} />
                    {w.offered_slot_id && <span className="ml-1.5 text-xs text-slate-500">(Slot #{w.offered_slot_id})</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {w.status === "offered" ? (
                      <div className="inline-flex gap-1.5">
                        <button onClick={() => respondWaitlist(w.id, true)} className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700">
                          Accept
                        </button>
                        <button onClick={() => respondWaitlist(w.id, false)} className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100">
                          Decline
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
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
