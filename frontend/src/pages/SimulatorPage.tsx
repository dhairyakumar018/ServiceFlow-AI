import { useState } from "react";
import { Mic, MicOff, PhoneCall, PhoneOff, Send } from "lucide-react";
import { api, type RunState, type VisitItem } from "../api";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  visits: VisitItem[];
  initialVisitId: number | null;
  onDataChanged: () => void;
}

const QUICK_PROMPTS = [
  { label: "Confirm (EN)", text: "Yes, I will be home. AC not cooling, near Metro Gate 2." },
  { label: "Confirm (HI)", text: "हाँ, मैं घर पर रहूँगा। फ्रिज ठंडा नहीं कर रहा, SBI Bank के पास।" },
  { label: "Case 3 Contradiction", text: "Actually, I will not be home" },
  { label: "Case 4 Vague", text: "Come sometime after lunch, maybe" },
  { label: "Case 5 Full Slot", text: "Reschedule to 2 PM" },
  { label: "Case 6 Burning Smell", text: "There is a burning smell coming from the AC" },
  { label: "Case 7 Repair Cost", text: "How much will the repair cost?" },
  { label: "Case 8 Opt-out", text: "Do not call me again" },
  { label: "Hinglish Landmark", text: "Ghar SBI bank ke paas hai, 4 PM aa sakte ho?" },
];

const GRAPH_NODES = ["calling", "validation", "retry", "detail", "safety_check", "rag", "clarify", "decision_agent", "opt_out", "handoff"];

export function SimulatorPage({ visits, initialVisitId, onDataChanged }: Props) {
  const [selectedVisitId, setSelectedVisitId] = useState<number>(initialVisitId || visits[0]?.id || 1);
  const [run, setRun] = useState<RunState | null>(null);
  const [textInput, setTextInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  async function startCall() {
    setError(null);
    setLoading(true);
    try {
      const state = await api.startRun(selectedVisitId);
      setRun(state);
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to start call");
    } finally {
      setLoading(false);
    }
  }

  async function sendKeypad(key: string) {
    if (!run) return;
    setError(null);
    setLoading(true);
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "keypad", value: key });
      setRun(state);
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send keypad input");
    } finally {
      setLoading(false);
    }
  }

  async function sendNoAnswer() {
    if (!run) return;
    setError(null);
    setLoading(true);
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "no_answer" });
      setRun(state);
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to record no answer");
    } finally {
      setLoading(false);
    }
  }

  async function sendText(custom?: string) {
    if (!run) return;
    const msg = (custom ?? textInput).trim();
    if (!msg) return;
    setError(null);
    setLoading(true);
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "text", value: msg });
      setRun(state);
      if (!custom) setTextInput("");
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to submit text");
    } finally {
      setLoading(false);
    }
  }

  async function acceptSlot(slotId: number) {
    if (!run) return;
    setError(null);
    setLoading(true);
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "accept_slot", slot_id: slotId });
      setRun(state);
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to accept slot");
    } finally {
      setLoading(false);
    }
  }

  function startVoice() {
    // Optional browser SpeechRecognition with clean text fallback
    const SR = (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SR) {
      setError("Browser voice input not supported here — please use the text box.");
      return;
    }
    const rec = new (SR as new () => {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    })();
    rec.lang = "hi-IN";
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0][0].transcript;
      setTextInput(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left: Controls & Transcript */}
      <div className="space-y-4 lg:col-span-7">
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[220px]">
              <label className="mb-1 block text-xs font-medium text-slate-600">Select Tomorrow&apos;s Visit</label>
              <select
                value={selectedVisitId}
                onChange={(e) => setSelectedVisitId(Number(e.target.value))}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                {visits.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.id} — {v.customer_name} ({v.appliance.replace(/_/g, " ")}, {v.status}
                    {v.do_not_call ? ", DNC" : ""})
                  </option>
                ))}
              </select>
            </div>
            <button
              onClick={startCall}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-md bg-navy-800 px-4 py-2 text-sm font-medium text-white hover:bg-navy-700 disabled:opacity-50"
            >
              <PhoneCall className="h-4 w-4" /> Start Simulated Call
            </button>
          </div>
          {error && <div className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>}
        </div>

        {/* Node Pipeline Indicator */}
        {run && (
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
              <span>Run: <code className="text-navy-800">{run.run_id}</code> · Mode: <strong>{run.llm_mode}</strong></span>
              <StatusBadge value={run.status} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {GRAPH_NODES.map((n) => (
                <span
                  key={n}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    run.current_node === n
                      ? "bg-navy-800 text-white"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {n}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Transcript */}
        <div className="flex min-h-[280px] max-h-[420px] flex-col rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-4 py-2.5 text-sm font-semibold text-navy-900">
            Call Transcript
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
            {!run ? (
              <p className="text-sm text-slate-400">Select a visit and click &ldquo;Start Simulated Call&rdquo; to begin.</p>
            ) : (
              run.messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[85%] rounded-lg px-3.5 py-2 text-sm ${
                      m.role === "user"
                        ? "bg-navy-800 text-white"
                        : m.role === "system"
                        ? "bg-amber-50 text-amber-900 border border-amber-200"
                        : "bg-slate-100 text-slate-900"
                    }`}
                  >
                    <div className="mb-0.5 text-[10px] uppercase tracking-wider opacity-70">
                      {m.role} · {m.node}
                    </div>
                    {m.content}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Keypad & Bilingual Text Controls */}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap gap-2">
            <button disabled={!run || loading} onClick={() => sendKeypad("1")} className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40">
              1 · Confirm
            </button>
            <button disabled={!run || loading} onClick={() => sendKeypad("2")} className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-40">
              2 · Cancel
            </button>
            <button disabled={!run || loading} onClick={() => sendKeypad("3")} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40">
              3 · Reschedule
            </button>
            <button disabled={!run || loading} onClick={() => sendKeypad("7")} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40">
              7 · Invalid Key
            </button>
            <button disabled={!run || loading} onClick={sendNoAnswer} className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-40">
              <PhoneOff className="h-3.5 w-3.5" /> No Answer
            </button>
          </div>

          <div className="flex gap-2">
            <input
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendText()}
              placeholder="Type Hindi, English, or Hinglish response…"
              disabled={!run || loading}
              className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
            />
            <button
              onClick={startVoice}
              disabled={!run || loading}
              title="Optional browser voice input (falls back to text)"
              className={`rounded-md border px-2.5 py-2 ${listening ? "border-rose-400 bg-rose-50 text-rose-700" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"} disabled:opacity-40`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              onClick={() => sendText()}
              disabled={!run || loading || !textInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-navy-800 px-4 py-2 text-sm font-medium text-white hover:bg-navy-700 disabled:opacity-40"
            >
              <Send className="h-4 w-4" /> Send
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 pt-1">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q.label}
                disabled={!run || loading}
                onClick={() => sendText(q.text)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-700 hover:border-navy-600 hover:bg-white disabled:opacity-40"
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Right: Structured Output, Decision, Alternatives, RAG */}
      <div className="space-y-4 lg:col-span-5">
        {run?.alternatives && run.alternatives.length > 0 && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-4">
            <h3 className="mb-2 text-sm font-semibold text-blue-900">Available Compatible Alternatives</h3>
            <div className="space-y-2">
              {run.alternatives.map((a) => (
                <div key={a.slot_id} className="flex items-center justify-between rounded border border-blue-200 bg-white px-3 py-2 text-xs">
                  <div>
                    <div className="font-semibold text-navy-900">{a.technician_name}</div>
                    <div className="text-slate-600">{a.visit_date} · {a.start_time.slice(0, 5)}–{a.end_time.slice(0, 5)} (Slot #{a.slot_id})</div>
                  </div>
                  <button
                    onClick={() => acceptSlot(a.slot_id)}
                    className="rounded bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-700"
                  >
                    Accept Slot
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-2 text-sm font-semibold text-navy-900">Decision &amp; Reason</h3>
          {run?.decision ? (
            <div className="space-y-1.5 text-sm">
              <div className="flex items-center gap-2">
                <StatusBadge value={String(run.decision.decision || "—")} />
                {run.human_handoff && <StatusBadge value={String(run.decision.handoff_priority || "handoff")} />}
              </div>
              <p className="text-slate-700">{String(run.decision.reason || "")}</p>
              {run.trace_url && (
                <a href={run.trace_url} target="_blank" rel="noreferrer" className="text-xs text-blue-700 underline">
                  View LangSmith trace ↗
                </a>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">No decision recorded yet.</p>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-2 text-sm font-semibold text-navy-900">Extracted Structured JSON</h3>
          <pre className="max-h-[240px] overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">
            {run?.extracted_details ? JSON.stringify(run.extracted_details, null, 2) : "// Waiting for customer message..."}
          </pre>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-2 text-sm font-semibold text-navy-900">RAG Retrieved Evidence</h3>
          {run?.retrieved_documents && run.retrieved_documents.length > 0 ? (
            <div className="space-y-2">
              {run.retrieved_documents.map((d) => (
                <div key={d.source_id} className="rounded border border-slate-200 bg-slate-50 p-2.5 text-xs">
                  <div className="flex justify-between font-semibold text-navy-800">
                    <span>{d.source_id}</span>
                    <span className="text-slate-500">sim {d.score.toFixed(2)}</span>
                  </div>
                  <p className="mt-1 text-slate-700">{d.content}</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400">No FAQ retrieval invoked in this run yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
