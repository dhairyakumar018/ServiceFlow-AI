const STYLE_MAP: Record<string, string> = {
  confirmed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  accepted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  resolved: "bg-emerald-50 text-emerald-700 border-emerald-200",
  rescheduled: "bg-blue-50 text-blue-700 border-blue-200",
  offered: "bg-blue-50 text-blue-700 border-blue-200",
  reserved: "bg-slate-100 text-slate-700 border-slate-200",
  scheduled: "bg-slate-100 text-slate-700 border-slate-200",
  waiting: "bg-slate-100 text-slate-700 border-slate-200",
  awaiting_input: "bg-indigo-50 text-indigo-700 border-indigo-200",
  retry_pending: "bg-amber-50 text-amber-800 border-amber-200",
  handoff_pending: "bg-orange-50 text-orange-800 border-orange-200",
  open: "bg-orange-50 text-orange-800 border-orange-200",
  high: "bg-orange-50 text-orange-800 border-orange-200",
  critical: "bg-rose-100 text-rose-800 border-rose-300 font-semibold",
  cancelled: "bg-rose-50 text-rose-700 border-rose-200",
  released: "bg-slate-100 text-slate-500 border-slate-200",
  opted_out: "bg-slate-800 text-slate-100 border-slate-700",
  declined: "bg-rose-50 text-rose-700 border-rose-200",
};

export function StatusBadge({ value }: { value: string }) {
  const key = (value || "unknown").toLowerCase();
  const cls = STYLE_MAP[key] || "bg-slate-100 text-slate-600 border-slate-200";
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {value.replace(/_/g, " ")}
    </span>
  );
}
