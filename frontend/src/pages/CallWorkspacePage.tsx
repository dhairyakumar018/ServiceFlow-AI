import { useEffect, useMemo, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  PanelLeft,
  Phone,
  Search,
  Send,
  Smartphone,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { api, type RunLogs, type RunState, type VisitItem } from "../api";
import { InspectorDrawer } from "../components/InspectorDrawer";
import { SmartphoneDialer, type PhoneScreenState } from "../components/SmartphoneDialer";
import { InitialAvatar, StatusBadge } from "../components/StatusBadge";
import { detectDisplayLanguage, speakText, stopSpeaking } from "../lib/audio";

export interface VoicePrefs {
  autoSpeak: boolean;
  muted: boolean;
  dtmfEnabled: boolean;
}

interface Props {
  visits: VisitItem[];
  initialVisitId: number | null;
  voicePrefs: VoicePrefs;
  onToggleMute: () => void;
  onDataChanged: () => void;
}

type FilterKey = "all" | "scheduled" | "confirmed" | "cancelled" | "rescheduled" | "retry_pending" | "handoff_pending";

const FILTERS: Array<{ id: FilterKey; label: string }> = [
  { id: "all", label: "All" },
  { id: "scheduled", label: "Scheduled" },
  { id: "confirmed", label: "Confirmed" },
  { id: "rescheduled", label: "Rescheduled" },
  { id: "cancelled", label: "Cancelled" },
  { id: "retry_pending", label: "Unanswered" },
  { id: "handoff_pending", label: "Escalated" },
];

const QUICK_INPUTS = [
  { label: "Confirm (EN)", text: "Yes, I will be home. AC not cooling, near Metro Gate 2." },
  { label: "Confirm (HI)", text: "हाँ, मैं घर पर रहूँगा। फ्रिज ठंडा नहीं कर रहा, SBI Bank के पास।" },
  { label: "Contradiction", text: "Actually, I will not be home" },
  { label: "Vague time", text: "Come sometime after lunch, maybe" },
  { label: "Full slot (2 PM)", text: "Reschedule to 2 PM" },
  { label: "Burning smell", text: "There is a burning smell coming from the AC" },
  { label: "Repair cost?", text: "How much will the repair cost?" },
  { label: "Opt-out", text: "Do not call me again" },
];

const NODE_LABELS: Record<string, string> = {
  calling: "Calling Agent",
  validation: "Input Validator",
  retry: "Retry Handler",
  detail: "Detail Agent",
  safety_check: "Safety Guardrail",
  rag: "RAG Assistant",
  clarify: "Clarification",
  decision_agent: "Decision Agent",
  opt_out: "Consent / Opt-Out",
  handoff: "Human Escalation",
  persist: "Persistence Sync",
};

function formatDur(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

export function CallWorkspacePage({
  visits,
  initialVisitId,
  voicePrefs,
  onToggleMute,
  onDataChanged,
}: Props) {
  const [selectedVisitId, setSelectedVisitId] = useState<number>(initialVisitId || visits[0]?.id || 1);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [runsByVisit, setRunsByVisit] = useState<Record<number, RunState>>({});
  const [logs, setLogs] = useState<RunLogs | null>(null);
  const [phoneState, setPhoneState] = useState<PhoneScreenState>("idle");
  const [durationSec, setDurationSec] = useState(0);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [textInput, setTextInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [listening, setListening] = useState(false);
  const [speakingMsgIdx, setSpeakingMsgIdx] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [mobileInboxOpen, setMobileInboxOpen] = useState(false);
  const [mobilePhoneOpen, setMobilePhoneOpen] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const run = runsByVisit[selectedVisitId] || null;
  const activeVisit = visits.find((v) => v.id === selectedVisitId) || visits[0] || null;

  useEffect(() => {
    if (initialVisitId) setSelectedVisitId(initialVisitId);
  }, [initialVisitId]);

  const inCall = ["connecting", "active", "keypad", "processing", "speaking"].includes(phoneState);

  // Real elapsed call timer only while simulated call is active
  useEffect(() => {
    if (!inCall) return;
    const t = setInterval(() => setDurationSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [inCall]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [run?.messages.length, phoneState]);

  useEffect(() => {
    if (!run) {
      setLogs(null);
      return;
    }
    api.runLogs(run.run_id).then(setLogs).catch(() => {});
  }, [run?.run_id, run?.messages.length]);

  const filteredVisits = useMemo(() => {
    return visits.filter((v) => {
      if (filter !== "all" && v.status !== filter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          v.customer_name.toLowerCase().includes(q) ||
          v.appliance.toLowerCase().includes(q) ||
          (v.problem_summary || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [visits, filter, search]);

  function maybeSpeak(text: string, lang: string, msgIndex?: number) {
    if (!voicePrefs.autoSpeak || voicePrefs.muted || !speakerOn) return;
    speakText(text, lang, {
      muted: voicePrefs.muted,
      onStart: () => {
        setSpeakingMsgIdx(msgIndex ?? -1);
        setPhoneState("speaking");
      },
      onEnd: () => {
        setSpeakingMsgIdx(null);
        setPhoneState((prev) => (prev === "speaking" ? "active" : prev));
      },
    });
  }

  function selectVisit(vid: number) {
    stopSpeaking();
    setSelectedVisitId(vid);
    setError(null);
    setLastKey(null);
    setMobileInboxOpen(false);
    const existing = runsByVisit[vid];
    if (existing && existing.status === "awaiting_input") {
      setPhoneState("active");
    } else if (existing && existing.status === "retry_pending") {
      setPhoneState("no_answer");
    } else if (existing) {
      setPhoneState("ended");
    } else {
      setPhoneState("idle");
      setDurationSec(0);
    }
  }

  async function startCall() {
    if (!activeVisit) return;
    stopSpeaking();
    setError(null);
    setLastKey(null);
    setDurationSec(0);
    setPhoneState("connecting");
    try {
      const state = await api.startRun(activeVisit.id);
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();
      if (state.status === "opted_out") {
        setPhoneState("ended");
      } else {
        setPhoneState("active");
        maybeSpeak(state.next_prompt, activeVisit.language, state.messages.length - 1);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to start call");
      setPhoneState("error");
    }
  }

  function endCall() {
    stopSpeaking();
    setSpeakingMsgIdx(null);
    setPhoneState("ended");
  }

  async function handleKeypad(digit: string) {
    if (!run || !activeVisit) return;
    setError(null);
    setLastKey(digit);
    setPhoneState("processing");
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "keypad", value: digit });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();
      const finished = ["completed", "handoff_pending", "opted_out"].includes(state.status);
      setPhoneState(finished ? "ended" : "keypad");
      maybeSpeak(state.next_prompt, activeVisit.language, state.messages.length - 1);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send keypad input");
      setPhoneState("error");
    }
  }

  async function handleNoAnswer() {
    if (!activeVisit) return;
    stopSpeaking();
    setError(null);
    setPhoneState("processing");
    try {
      let currentRun = run;
      if (!currentRun) {
        currentRun = await api.startRun(activeVisit.id);
      }
      const state = await api.submitResponse(currentRun.run_id, { input_type: "no_answer" });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      setPhoneState("no_answer");
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to record no answer");
      setPhoneState("error");
    }
  }

  async function handleSendText(custom?: string) {
    if (!run || !activeVisit) return;
    const msg = (custom ?? textInput).trim();
    if (!msg) return;
    setError(null);
    setPhoneState("processing");
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "text", value: msg });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      if (!custom) setTextInput("");
      onDataChanged();
      const finished = ["completed", "handoff_pending", "opted_out"].includes(state.status);
      setPhoneState(finished ? "ended" : "active");
      maybeSpeak(state.next_prompt, activeVisit.language, state.messages.length - 1);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send message");
      setPhoneState("error");
    }
  }

  async function handleAcceptSlot(slotId: number) {
    if (!run || !activeVisit) return;
    setError(null);
    setPhoneState("processing");
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "accept_slot", slot_id: slotId });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      setPhoneState("ended");
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to accept slot");
      setPhoneState("error");
    }
  }

  function handleMic() {
    const SR =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SR) {
      setError("Browser speech recognition is unavailable — please type in the input box.");
      return;
    }
    const rec = new (SR as new () => {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    })();
    rec.lang = activeVisit?.language === "hi" ? "hi-IN" : "en-IN";
    setListening(true);
    rec.onresult = (e) => {
      setTextInput(e.results[0][0].transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  function togglePlayMessage(idx: number, text: string) {
    if (speakingMsgIdx === idx) {
      stopSpeaking();
      setSpeakingMsgIdx(null);
      setPhoneState((prev) => (prev === "speaking" ? "active" : prev));
      return;
    }
    const ok = speakText(text, activeVisit?.language || "en", {
      muted: false,
      onStart: () => {
        setSpeakingMsgIdx(idx);
        setPhoneState("speaking");
      },
      onEnd: () => {
        setSpeakingMsgIdx(null);
        setPhoneState((prev) => (prev === "speaking" ? "active" : prev));
      },
    });
    if (!ok) setError("Browser speech synthesis is unavailable on this device.");
  }

  const slotLabel = activeVisit?.slot
    ? `${activeVisit.slot.start_time}–${activeVisit.slot.end_time}`
    : "No active slot";

  const inboxContent = (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900">
      <div className="border-b border-slate-200 p-3 dark:border-slate-800">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Customer Inbox ({filteredVisits.length})
          </h3>
          <button onClick={() => setMobileInboxOpen(false)} className="rounded p-1 text-slate-400 lg:hidden">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customers…"
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                filter === f.id
                  ? "bg-blue-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
        {filteredVisits.length === 0 ? (
          <p className="p-4 text-center text-xs text-slate-400">No matching appointments.</p>
        ) : (
          filteredVisits.map((v) => {
            const active = v.id === selectedVisitId;
            const hasUnread = v.status === "handoff_pending" || v.status === "retry_pending";
            return (
              <button
                key={v.id}
                onClick={() => selectVisit(v.id)}
                className={`flex w-full items-start gap-2.5 px-3 py-3 text-left transition-colors ${
                  active
                    ? "bg-blue-50/80 border-l-2 border-l-blue-600 dark:bg-blue-950/35"
                    : "hover:bg-slate-50 dark:hover:bg-slate-800/50 border-l-2 border-l-transparent"
                }`}
              >
                <InitialAvatar name={v.customer_name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                      {v.customer_name}
                    </span>
                    {hasUnread && <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600" />}
                  </div>
                  <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    {v.appliance.replace(/_/g, " ")} · {v.slot ? `${v.slot.start_time}–${v.slot.end_time}` : "No slot"}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <StatusBadge value={v.status} />
                    <span className="text-[10px] uppercase text-slate-400">{v.language}</span>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  const dialerProps = {
    customerName: activeVisit?.customer_name || "Customer",
    appliance: activeVisit?.appliance || "appliance",
    slotLabel,
    phoneState,
    durationSec,
    muted: voicePrefs.muted,
    speakerOn,
    listening,
    dtmfEnabled: voicePrefs.dtmfEnabled,
    errorText: error,
    lastKey,
    onStartCall: startCall,
    onSimulateIncoming: () => setPhoneState("incoming"),
    onAnswerIncoming: startCall,
    onEndCall: endCall,
    onKeypadPress: handleKeypad,
    onNoAnswer: handleNoAnswer,
    onToggleMute,
    onToggleSpeaker: () => setSpeakerOn((s) => !s),
    onToggleMic: handleMic,
  };

  return (
    <div className="relative flex h-[calc(100vh-52px)] overflow-hidden">
      {/* Mobile Inbox Overlay */}
      {mobileInboxOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileInboxOpen(false)} />
          <div className="relative z-10 w-80 max-w-[85vw] border-r border-slate-200 dark:border-slate-800">
            {inboxContent}
          </div>
        </div>
      )}

      {/* Left Column: Customer Inbox (Desktop) */}
      <aside className="hidden w-[290px] shrink-0 border-r border-slate-200 lg:block dark:border-slate-800">
        {inboxContent}
      </aside>

      {/* Center Column: Conversation Thread + Inspector Drawer */}
      <section className="flex min-w-0 flex-1 flex-col bg-[#F6F8FB] dark:bg-[#090E1A]">
        {/* Conversation Header */}
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              onClick={() => setMobileInboxOpen(true)}
              className="rounded border border-slate-200 p-1.5 text-slate-600 lg:hidden dark:border-slate-700 dark:text-slate-300"
              title="Open customer inbox"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            {activeVisit && <InitialAvatar name={activeVisit.customer_name} size="md" />}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                  {activeVisit?.customer_name || "Select a customer"}
                </h2>
                {activeVisit && <StatusBadge value={activeVisit.status} />}
                {activeVisit?.do_not_call && <StatusBadge value="opted_out" />}
              </div>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {activeVisit
                  ? `${activeVisit.appliance.replace(/_/g, " ")} · ${activeVisit.slot?.technician || "Unassigned"} (${slotLabel})`
                  : "—"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {inCall && (
              <span className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-700 sm:inline-flex dark:bg-emerald-950/60 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {formatDur(durationSec)}
              </span>
            )}
            <button
              onClick={() => setMobilePhoneOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 xl:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Smartphone className="h-3.5 w-3.5" /> Dialer
            </button>
            {!inCall && activeVisit && (
              <button
                onClick={startCall}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Phone className="h-3.5 w-3.5" /> Start Call
              </button>
            )}
          </div>
        </header>

        {/* Conversation Thread */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}

          {!run ? (
            <div className="mx-auto mt-16 max-w-md rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center dark:border-slate-700 dark:bg-slate-900">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <Phone className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
                Start a simulated call with {activeVisit?.customer_name}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Click the green Call button on the smartphone simulator (or Start Call above) to invoke the live LangGraph agent workflow.
              </p>
            </div>
          ) : (
            <>
              {run.messages.map((m, idx) => {
                const prevNode = idx > 0 ? run.messages[idx - 1].node : null;
                const showTransition = m.node && m.node !== prevNode;
                const langTag = detectDisplayLanguage(m.content);
                const isUser = m.role === "user";
                const isSystem = m.role === "system";
                return (
                  <div key={idx} className="space-y-1.5">
                    {showTransition && (
                      <div className="flex items-center gap-2 py-1">
                        <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                        <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[10px] font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                          {NODE_LABELS[m.node] || m.node}
                        </span>
                        <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                      </div>
                    )}
                    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[82%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed shadow-xs ${
                          isUser
                            ? "bg-blue-600 text-white"
                            : isSystem
                            ? "border border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200"
                            : "border border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between gap-3 text-[10px] opacity-75">
                          <span className="uppercase tracking-wider">{m.role}</span>
                          <span className="rounded bg-black/10 px-1 py-px font-mono text-[9px] dark:bg-white/10">
                            {langTag}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap">{m.content}</p>
                        {!isUser && !isSystem && (
                          <div className="mt-1.5 flex items-center gap-2">
                            <button
                              onClick={() => togglePlayMessage(idx, m.content)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-300"
                            >
                              {speakingMsgIdx === idx ? (
                                <>
                                  <Square className="h-2.5 w-2.5 fill-current" /> Stop
                                </>
                              ) : (
                                <>
                                  <Volume2 className="h-2.5 w-2.5" /> Play
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Alternative Slots Offer Cards (Case 5) */}
              {run.alternatives.length > 0 && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900/70 dark:bg-blue-950/30">
                  <div className="mb-2 text-xs font-semibold text-blue-900 dark:text-blue-200">
                    Compatible Open Alternatives (Select to Reschedule Atomically)
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {run.alternatives.map((a) => (
                      <div
                        key={a.slot_id}
                        className="flex items-center justify-between rounded-md border border-blue-200 bg-white px-3 py-2 text-xs dark:border-blue-800 dark:bg-slate-900"
                      >
                        <div>
                          <div className="font-semibold text-slate-900 dark:text-white">{a.technician_name}</div>
                          <div className="text-[11px] text-slate-500">
                            {a.start_time.slice(0, 5)}–{a.end_time.slice(0, 5)} · Slot #{a.slot_id}
                          </div>
                        </div>
                        <button
                          onClick={() => handleAcceptSlot(a.slot_id)}
                          className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
                        >
                          Accept
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Processing Indicator */}
              {phoneState === "processing" && (
                <div className="flex justify-start">
                  <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce" />
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:0.15s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:0.3s]" />
                    <span>Running LangGraph agent…</span>
                  </div>
                </div>
              )}
              <div ref={threadEndRef} />
            </>
          )}
        </div>

        {/* Composer */}
        <div className="border-t border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {QUICK_INPUTS.map((q) => (
              <button
                key={q.label}
                disabled={!run || phoneState === "processing"}
                onClick={() => handleSendText(q.text)}
                className="whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 hover:border-blue-400 hover:text-blue-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                {q.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSendText()}
              placeholder="Reply in English, Hindi (देवनागरी), or Hinglish…"
              disabled={!run || phoneState === "processing"}
              className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-blue-500 focus:bg-white focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <button
              onClick={handleMic}
              disabled={!run || phoneState === "processing"}
              title="Browser speech recognition"
              className={`rounded-md border p-2 transition-colors disabled:opacity-40 ${
                listening
                  ? "border-rose-400 bg-rose-50 text-rose-600 dark:bg-rose-950/50"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              onClick={() => handleSendText()}
              disabled={!run || !textInput.trim() || phoneState === "processing"}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Send className="h-4 w-4" /> Send
            </button>
          </div>
        </div>

        {/* Expandable Developer Inspector */}
        <InspectorDrawer
          run={run}
          logs={logs}
          open={inspectorOpen}
          onToggle={() => setInspectorOpen((o) => !o)}
        />
      </section>

      {/* Right Column: Realistic Smartphone Simulator (Desktop) */}
      <aside className="hidden w-[348px] shrink-0 overflow-y-auto border-l border-slate-200 bg-[#EEF2F7] px-4 py-5 xl:flex xl:flex-col xl:items-center dark:border-slate-800 dark:bg-[#0B111E]">
        <SmartphoneDialer {...dialerProps} />
      </aside>

      {/* Mobile / Tablet Smartphone Modal */}
      {mobilePhoneOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 xl:hidden">
          <div className="relative">
            <button
              onClick={() => setMobilePhoneOpen(false)}
              className="absolute -right-2 -top-2 z-10 rounded-full bg-white p-1.5 text-slate-700 shadow dark:bg-slate-800 dark:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
            <SmartphoneDialer {...dialerProps} />
          </div>
        </div>
      )}
    </div>
  );
}
