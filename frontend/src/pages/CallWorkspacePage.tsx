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
import {
  api,
  getDemoSessionId,
  getOperatorHeader,
  type RunLogs,
  type RunState,
  type TurnLatencyMetrics,
  type VisitItem,
} from "../api";
import { InspectorDrawer } from "../components/InspectorDrawer";
import { SmartphoneDialer } from "../components/SmartphoneDialer";
import { InitialAvatar, StatusBadge } from "../components/StatusBadge";
import { detectDisplayLanguage } from "../lib/audio";
import { AudioPlaybackManager, base64ToBlob } from "../lib/audioManager";
import { CALL_STATE_META, isCallActive, type CallLifecycleState } from "../lib/callMachine";
import { ContinuousVoiceListener } from "../lib/vadListener";

export interface VoicePrefs {
  autoSpeak: boolean;
  continuousListening: boolean;
  allowBargeIn: boolean;
  muted: boolean;
  dtmfEnabled: boolean;
  ringEnabled: boolean;
  volume: number;
  speed: number;
  silenceMs: number;
  energyThreshold: number;
  ttsProvider: string;
  sttProvider: string;
  voiceId: string;
  language: string;
  micDeviceId: string;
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

function buildWsUrl(sessionId: string): string {
  const apiBase = import.meta.env.VITE_API_BASE_URL || "";
  if (apiBase.startsWith("https://")) return apiBase.replace("https://", "wss://") + `/ws/calls/${sessionId}`;
  if (apiBase.startsWith("http://")) return apiBase.replace("http://", "ws://") + `/ws/calls/${sessionId}`;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/calls/${sessionId}`;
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
  const [lastMetrics, setLastMetrics] = useState<TurnLatencyMetrics | null>(null);
  const [callState, setCallState] = useState<CallLifecycleState>("idle");
  const [durationSec, setDurationSec] = useState(0);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [textInput, setTextInput] = useState("");
  const [partialTranscript, setPartialTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [micLevel, setMicLevel] = useState(0);
  const [audioProgress, setAudioProgress] = useState(0);
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);
  const [transportMode, setTransportMode] = useState<"ws" | "rest">("rest");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [mobileInboxOpen, setMobileInboxOpen] = useState(false);
  const [mobilePhoneOpen, setMobilePhoneOpen] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const audioMgrRef = useRef<AudioPlaybackManager>(new AudioPlaybackManager());
  const vadRef = useRef<ContinuousVoiceListener>(new ContinuousVoiceListener());
  const wsRef = useRef<WebSocket | null>(null);
  const wsChunksRef = useRef<Record<string, { mime: string; chunks: string[]; provider: string; cached: boolean; latency: number }>>({});
  const callStateRef = useRef<CallLifecycleState>("idle");
  const runRef = useRef<RunState | null>(null);
  const prefsRef = useRef<VoicePrefs>(voicePrefs);
  const pendingEndAfterAudioRef = useRef(false);

  const run = runsByVisit[selectedVisitId] || null;
  const activeVisit = visits.find((v) => v.id === selectedVisitId) || visits[0] || null;
  const inCall = isCallActive(callState);

  callStateRef.current = callState;
  runRef.current = run;
  prefsRef.current = voicePrefs;

  useEffect(() => {
    if (initialVisitId) setSelectedVisitId(initialVisitId);
  }, [initialVisitId]);

  // Sync audio manager settings
  useEffect(() => {
    const mgr = audioMgrRef.current;
    mgr.setVolume(voicePrefs.volume);
    mgr.setMuted(voicePrefs.muted);
    mgr.setSpeakerOn(speakerOn);
    mgr.setSpeed(voicePrefs.speed);
    if (inCall) {
      vadRef.current.setPaused(voicePrefs.muted || callState === "on_hold" || callState === "ai_speaking" || callState === "processing");
    }
  }, [voicePrefs.volume, voicePrefs.muted, voicePrefs.speed, speakerOn, inCall, callState]);

  // Wire audio playback lifecycle callbacks (turn-based echo prevention!)
  useEffect(() => {
    const mgr = audioMgrRef.current;
    mgr.setCallbacks({
      onStart: (id) => {
        setPlayingMsgId(id);
        // Pause microphone cleanly while AI speaks so it never transcribes itself
        if (!prefsRef.current.allowBargeIn) {
          vadRef.current.setPaused(true);
        }
        setCallState((prev) => (isCallActive(prev) ? "ai_speaking" : prev));
      },
      onProgress: (p) => setAudioProgress(p),
      onComplete: () => setPlayingMsgId(null),
      onQueueEmpty: () => {
        setPlayingMsgId(null);
        setAudioProgress(0);
        if (pendingEndAfterAudioRef.current) {
          pendingEndAfterAudioRef.current = false;
          finalizeEndCall("ended");
          return;
        }
        if (isCallActive(callStateRef.current) && callStateRef.current !== "on_hold") {
          if (prefsRef.current.muted) {
            setCallState("muted");
          } else if (prefsRef.current.continuousListening) {
            setCallState("listening");
            vadRef.current.setPaused(false);
          } else {
            setCallState("connected");
          }
        }
      },
      onError: (msg) => setError(msg),
    });

    return () => {
      mgr.stopAll();
      vadRef.current.stop();
      wsRef.current?.close();
    };
  }, []);

  // Active call duration timer
  useEffect(() => {
    if (!inCall || callState === "on_hold") return;
    const t = setInterval(() => setDurationSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [inCall, callState]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [run?.messages.length, partialTranscript, callState]);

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

  function finalizeEndCall(nextState: CallLifecycleState = "ended") {
    audioMgrRef.current.stopAll();
    vadRef.current.stop();
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ action: "end_call" }));
        }
        wsRef.current.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }
    setPartialTranscript("");
    setMicLevel(0);
    setPlayingMsgId(null);
    setCallState(nextState);
  }

  async function autoSpeakResponse(msgId: string, text: string, lang: string, preloadedBlob?: Blob | null) {
    if (!prefsRef.current.autoSpeak || !text.trim()) {
      if (pendingEndAfterAudioRef.current) {
        pendingEndAfterAudioRef.current = false;
        finalizeEndCall("ended");
      }
      return;
    }
    if (preloadedBlob) {
      audioMgrRef.current.enqueue({ id: msgId, text, language: lang, audioBytes: preloadedBlob });
      return;
    }
    try {
      const tts = await api.voiceTTS({
        text,
        provider: prefsRef.current.ttsProvider,
        language: prefsRef.current.language === "auto" ? lang : prefsRef.current.language,
        voice_id: prefsRef.current.voiceId || undefined,
        speed: prefsRef.current.speed,
      });
      setLastMetrics((prev) => ({
        stt_ms: prev?.stt_ms || 0,
        agent_ms: prev?.agent_ms || 0,
        tts_ms: tts.latency_ms,
        total_ms: (prev?.stt_ms || 0) + (prev?.agent_ms || 0) + tts.latency_ms,
        tts_provider: tts.provider,
        cached: tts.cached,
      }));
      const blob = tts.audio_base64 && !tts.fallback_to_browser ? base64ToBlob(tts.audio_base64, tts.mime_type) : null;
      audioMgrRef.current.enqueue({
        id: msgId,
        text: tts.spoken_text || text,
        language: lang,
        audioBytes: blob,
      });
    } catch {
      // Graceful fallback to browser speech synthesis
      audioMgrRef.current.enqueue({ id: msgId, text, language: lang });
    }
  }

  function startMicIfEnabled() {
    if (!prefsRef.current.continuousListening) return;
    vadRef.current.setCallbacks({
      onLevel: (lvl) => setMicLevel(lvl),
      onSpeechStart: () => {
        // Optional barge-in: if user speaks while AI is talking and enabled
        if (prefsRef.current.allowBargeIn && audioMgrRef.current.isPlaying()) {
          audioMgrRef.current.stopAll();
        }
        if (isCallActive(callStateRef.current) && callStateRef.current !== "on_hold") {
          setCallState("customer_speaking");
        }
      },
      onSpeechEnd: () => {
        if (callStateRef.current === "customer_speaking") {
          setCallState("listening");
        }
      },
      onPartialTranscript: (txt) => setPartialTranscript(txt),
      onFinalTranscript: (txt) => {
        setPartialTranscript("");
        if (txt.trim() && runRef.current && callStateRef.current !== "processing") {
          void sendCustomerText(txt.trim());
        }
      },
      onError: (msg) => setError(msg),
    });
    void vadRef.current.start(
      {
        deviceId: prefsRef.current.micDeviceId || undefined,
        silenceMs: prefsRef.current.silenceMs,
        energyThreshold: prefsRef.current.energyThreshold,
        language:
          prefsRef.current.language !== "auto"
            ? prefsRef.current.language
            : activeVisit?.language === "hi"
            ? "hi-IN"
            : "en-IN",
      },
      false // Browser SpeechRecognition continuous fallback works reliably everywhere with zero paid STT keys
    );
  }

  function selectVisit(vid: number) {
    finalizeEndCall("idle");
    setSelectedVisitId(vid);
    setError(null);
    setLastKey(null);
    setMobileInboxOpen(false);
    const existing = runsByVisit[vid];
    if (existing) {
      // Never auto-replay historical messages when switching customers
      audioMgrRef.current.markHistoricalAsPlayed(existing.messages.map((_, i) => `${existing.run_id}:m${i + 1}`));
      setCallState(existing.status === "retry_pending" ? "no_answer" : "ended");
    } else {
      setDurationSec(0);
      setCallState("idle");
    }
  }

  function attachWebSocket(visitId: number): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const ws = new WebSocket(buildWsUrl(getDemoSessionId()));
        const timer = setTimeout(() => {
          ws.close();
          resolve(false);
        }, 2500);

        ws.onopen = () => {
          clearTimeout(timer);
          wsRef.current = ws;
          setTransportMode("ws");
          ws.send(
            JSON.stringify({
              action: "start_call",
              visit_id: visitId,
              demo_live_key: getOperatorHeader("live") || undefined,
              voice: {
                tts_provider: prefsRef.current.ttsProvider,
                stt_provider: prefsRef.current.sttProvider,
                voice_id: prefsRef.current.voiceId || undefined,
                language: prefsRef.current.language,
                speed: prefsRef.current.speed,
              },
            })
          );
          resolve(true);
        };

        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.event === "call.ringing") {
              setCallState("ringing");
            } else if (msg.event === "call.connected") {
              setCallState("connected");
              startMicIfEnabled();
            } else if (msg.event === "agent.processing") {
              setCallState("processing");
            } else if (msg.event === "agent.response") {
              const state = msg.state as RunState;
              setRunsByVisit((prev) => ({ ...prev, [state.visit_id]: state }));
              if (msg.metrics) setLastMetrics(msg.metrics);
              onDataChanged();
              if (["completed", "handoff_pending", "opted_out", "retry_pending"].includes(state.status)) {
                pendingEndAfterAudioRef.current = true;
              }
              // Auto-speak immediately if REST fallback hasn't already queued it
              if (state.next_prompt && prefsRef.current.ttsProvider === "browser") {
                audioMgrRef.current.enqueue({
                  id: msg.message_id,
                  text: state.next_prompt,
                  language: activeVisit?.language || "en",
                });
              }
            } else if (msg.event === "audio.started") {
              wsChunksRef.current[msg.message_id] = {
                mime: msg.mime_type || "audio/mpeg",
                chunks: [],
                provider: msg.provider,
                cached: Boolean(msg.cached),
                latency: Number(msg.latency_ms || 0),
              };
              setLastMetrics((prev) => ({
                stt_ms: prev?.stt_ms || 0,
                agent_ms: prev?.agent_ms || 0,
                tts_ms: Number(msg.latency_ms || 0),
                total_ms: (prev?.agent_ms || 0) + Number(msg.latency_ms || 0),
                tts_provider: msg.provider,
                cached: Boolean(msg.cached),
              }));
              if (msg.fallback_to_browser && msg.spoken_text && prefsRef.current.autoSpeak) {
                audioMgrRef.current.enqueue({
                  id: msg.message_id,
                  text: msg.spoken_text,
                  language: activeVisit?.language || "en",
                });
              }
            } else if (msg.event === "audio.chunk") {
              wsChunksRef.current[msg.message_id]?.chunks.push(msg.data);
            } else if (msg.event === "audio.completed") {
              const entry = wsChunksRef.current[msg.message_id];
              if (entry && entry.chunks.length > 0 && prefsRef.current.autoSpeak) {
                const binaryParts = entry.chunks.map((c) => {
                  const s = atob(c);
                  const arr = new Uint8Array(s.length);
                  for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
                  return arr;
                });
                const blob = new Blob(binaryParts, { type: entry.mime });
                audioMgrRef.current.enqueue({
                  id: msg.message_id,
                  text: runRef.current?.next_prompt || "",
                  language: activeVisit?.language || "en",
                  audioBytes: blob,
                });
              }
              delete wsChunksRef.current[msg.message_id];
            } else if (msg.event === "call.error") {
              setError(msg.detail || "Call session error");
              setCallState("error");
            }
          } catch {
            /* ignore malformed frame */
          }
        };

        ws.onerror = () => {
          clearTimeout(timer);
          resolve(false);
        };

        ws.onclose = () => {
          wsRef.current = null;
          setTransportMode("rest");
        };
      } catch {
        resolve(false);
      }
    });
  }

  async function startCall() {
    if (!activeVisit) return;
    // 1. Unlock browser autoplay inside direct user click gesture
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    pendingEndAfterAudioRef.current = false;
    setError(null);
    setLastKey(null);
    setPartialTranscript("");
    setDurationSec(0);
    setCallState("ringing");

    // Try real-time WebSocket transport first; seamlessly fall back to REST if WS blocked
    const wsOk = await attachWebSocket(activeVisit.id);
    if (wsOk) return;

    setTransportMode("rest");
    setCallState("connecting");
    try {
      const t0 = performance.now();
      const state = await api.startRun(activeVisit.id);
      const agentMs = Math.round(performance.now() - t0);
      setLastMetrics({ stt_ms: 0, agent_ms: agentMs, tts_ms: 0, total_ms: agentMs });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();

      if (state.status === "opted_out") {
        pendingEndAfterAudioRef.current = true;
      } else {
        setCallState("connected");
        startMicIfEnabled();
      }
      await autoSpeakResponse(`${state.run_id}:m${state.messages.length}`, state.next_prompt, activeVisit.language);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to start call");
      setCallState("error");
    }
  }

  async function handleKeypad(digit: string) {
    if (!run || !activeVisit) return;
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    setError(null);
    setLastKey(digit);
    setCallState("processing");

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "dtmf",
          run_id: run.run_id,
          digit,
          demo_live_key: getOperatorHeader("live") || undefined,
          voice: {
            tts_provider: prefsRef.current.ttsProvider,
            language: prefsRef.current.language,
            voice_id: prefsRef.current.voiceId || undefined,
            speed: prefsRef.current.speed,
          },
        })
      );
      return;
    }

    try {
      const t0 = performance.now();
      const state = await api.submitResponse(run.run_id, { input_type: "keypad", value: digit });
      const agentMs = Math.round(performance.now() - t0);
      setLastMetrics({ stt_ms: 0, agent_ms: agentMs, tts_ms: 0, total_ms: agentMs });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();
      if (["completed", "handoff_pending", "opted_out"].includes(state.status)) {
        pendingEndAfterAudioRef.current = true;
      }
      await autoSpeakResponse(`${state.run_id}:m${state.messages.length}`, state.next_prompt, activeVisit.language);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send keypad input");
      setCallState("error");
    }
  }

  async function handleNoAnswer() {
    if (!activeVisit) return;
    finalizeEndCall("processing");
    setError(null);
    try {
      const current = run || (await api.startRun(activeVisit.id));
      const state = await api.submitResponse(current.run_id, { input_type: "no_answer" });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      setCallState("no_answer");
      onDataChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to record no answer");
      setCallState("error");
    }
  }

  async function sendCustomerText(custom?: string) {
    if (!run || !activeVisit) return;
    const msg = (custom ?? textInput).trim();
    if (!msg) return;
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    setError(null);
    setPartialTranscript("");
    setCallState("processing");
    if (!custom) setTextInput("");

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "transcript",
          run_id: run.run_id,
          text: msg,
          demo_live_key: getOperatorHeader("live") || undefined,
          voice: {
            tts_provider: prefsRef.current.ttsProvider,
            language: prefsRef.current.language,
            voice_id: prefsRef.current.voiceId || undefined,
            speed: prefsRef.current.speed,
          },
        })
      );
      return;
    }

    try {
      const t0 = performance.now();
      const state = await api.submitResponse(run.run_id, { input_type: "text", value: msg });
      const agentMs = Math.round(performance.now() - t0);
      setLastMetrics({ stt_ms: 0, agent_ms: agentMs, tts_ms: 0, total_ms: agentMs });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();
      if (["completed", "handoff_pending", "opted_out"].includes(state.status)) {
        pendingEndAfterAudioRef.current = true;
      }
      await autoSpeakResponse(`${state.run_id}:m${state.messages.length}`, state.next_prompt, activeVisit.language);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send message");
      setCallState("error");
    }
  }

  async function handleAcceptSlot(slotId: number) {
    if (!run || !activeVisit) return;
    audioMgrRef.current.unlock();
    setError(null);
    setCallState("processing");
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "accept_slot", slot_id: slotId });
      setRunsByVisit((prev) => ({ ...prev, [activeVisit.id]: state }));
      onDataChanged();
      pendingEndAfterAudioRef.current = true;
      await autoSpeakResponse(`${state.run_id}:m${state.messages.length}`, state.next_prompt, activeVisit.language);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to accept slot");
      setCallState("error");
    }
  }

  function toggleHold() {
    if (callState === "on_hold") {
      setCallState(voicePrefs.muted ? "muted" : "listening");
      vadRef.current.setPaused(voicePrefs.muted);
    } else {
      audioMgrRef.current.stopAll();
      vadRef.current.setPaused(true);
      setCallState("on_hold");
    }
  }

  function replayMessage(msgId: string, text: string) {
    audioMgrRef.current.unlock();
    if (playingMsgId === msgId) {
      audioMgrRef.current.stopAll();
      setPlayingMsgId(null);
      return;
    }
    audioMgrRef.current.enqueue({
      id: msgId,
      text,
      language: activeVisit?.language || "en",
      isReplay: true,
    });
  }

  const slotLabel = activeVisit?.slot ? `${activeVisit.slot.start_time}–${activeVisit.slot.end_time}` : "No active slot";
  const meta = CALL_STATE_META[callState];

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

      <div className="flex-1 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/70">
        {filteredVisits.map((v) => {
          const active = v.id === selectedVisitId;
          const unread = v.status === "handoff_pending" || v.status === "retry_pending";
          return (
            <button
              key={v.id}
              onClick={() => selectVisit(v.id)}
              className={`flex w-full items-start gap-2.5 border-l-2 px-3 py-3 text-left transition-colors ${
                active
                  ? "border-l-blue-600 bg-blue-50/80 dark:bg-blue-950/35"
                  : "border-l-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50"
              }`}
            >
              <InitialAvatar name={v.customer_name} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    {v.customer_name}
                  </span>
                  {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-blue-600" />}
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
        })}
      </div>
    </div>
  );

  const dialerProps = {
    customerName: activeVisit?.customer_name || "Customer",
    appliance: activeVisit?.appliance || "appliance",
    slotLabel,
    callState,
    durationSec,
    muted: voicePrefs.muted,
    speakerOn,
    dtmfEnabled: voicePrefs.dtmfEnabled,
    ringEnabled: voicePrefs.ringEnabled,
    micLevel,
    audioProgress,
    errorText: error,
    lastKey,
    onStartCall: startCall,
    onSimulateIncoming: () => setCallState("incoming"),
    onAnswerIncoming: startCall,
    onEndCall: () => finalizeEndCall("ended"),
    onKeypadPress: handleKeypad,
    onNoAnswer: handleNoAnswer,
    onToggleMute,
    onToggleSpeaker: () => setSpeakerOn((s) => !s),
    onToggleHold: toggleHold,
  };

  return (
    <div className="relative flex h-[calc(100vh-52px)] overflow-hidden">
      {mobileInboxOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileInboxOpen(false)} />
          <div className="relative z-10 w-80 max-w-[85vw] border-r border-slate-200 dark:border-slate-800">
            {inboxContent}
          </div>
        </div>
      )}

      <aside className="hidden w-[285px] shrink-0 border-r border-slate-200 lg:block dark:border-slate-800">
        {inboxContent}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-[#F6F8FB] dark:bg-[#090E1A]">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              onClick={() => setMobileInboxOpen(true)}
              className="rounded border border-slate-200 p-1.5 text-slate-600 lg:hidden dark:border-slate-700 dark:text-slate-300"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            {activeVisit && <InitialAvatar name={activeVisit.customer_name} size="md" />}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                  {activeVisit?.customer_name || "Select a customer"}
                </h2>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {meta.shortLabel}
                </span>
                {activeVisit?.do_not_call && <StatusBadge value="opted_out" />}
              </div>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {activeVisit
                  ? `${activeVisit.appliance.replace(/_/g, " ")} · ${activeVisit.slot?.technician || "Unassigned"} (${slotLabel}) · ${transportMode.toUpperCase()}`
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

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}

          {!run ? (
            <div className="mx-auto mt-14 max-w-md rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center dark:border-slate-700 dark:bg-slate-900">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <Phone className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
                Ready for a simulated voice call with {activeVisit?.customer_name}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Click the green Call button (or Start Call). Audio unlocks automatically, the AI speaks its greeting aloud, and continuous hands-free listening begins once the greeting finishes.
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
                const msgId = `${run.run_id}:m${idx + 1}`;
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
                              onClick={() => replayMessage(msgId, m.content)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-300"
                            >
                              {playingMsgId === msgId ? (
                                <>
                                  <Square className="h-2.5 w-2.5 fill-current" /> Stop
                                </>
                              ) : (
                                <>
                                  <Volume2 className="h-2.5 w-2.5" /> Replay
                                </>
                              )}
                            </button>
                            {playingMsgId === msgId && (
                              <span className="text-[10px] text-sky-600 dark:text-sky-400">Speaking…</span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {partialTranscript && (
                <div className="flex justify-end">
                  <div className="max-w-[75%] rounded-xl border border-dashed border-blue-400 bg-blue-50/70 px-3.5 py-2 text-xs italic text-blue-800 dark:bg-blue-950/30 dark:text-blue-200">
                    {partialTranscript}…
                  </div>
                </div>
              )}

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

              {callState === "processing" && (
                <div className="flex justify-start">
                  <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce" />
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:0.15s]" />
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:0.3s]" />
                    <span>Processing with LangGraph…</span>
                  </div>
                </div>
              )}
              <div ref={threadEndRef} />
            </>
          )}
        </div>

        {/* Manual text fallback composer */}
        <div className="border-t border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {QUICK_INPUTS.map((q) => (
              <button
                key={q.label}
                disabled={!run || callState === "processing"}
                onClick={() => sendCustomerText(q.text)}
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
              onKeyDown={(e) => e.key === "Enter" && sendCustomerText()}
              placeholder={
                callState === "listening"
                  ? "Hands-free mic listening… or type fallback here"
                  : "Type English, Hindi (देवनागरी), or Hinglish fallback…"
              }
              disabled={!run || callState === "processing"}
              className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-blue-500 focus:bg-white focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <button
              onClick={onToggleMute}
              disabled={!inCall}
              title={voicePrefs.muted ? "Unmute microphone" : "Mute microphone"}
              className={`rounded-md border p-2 transition-colors disabled:opacity-40 ${
                voicePrefs.muted
                  ? "border-amber-400 bg-amber-50 text-amber-700 dark:bg-amber-950/50"
                  : callState === "listening" || callState === "customer_speaking"
                  ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {voicePrefs.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              onClick={() => sendCustomerText()}
              disabled={!run || !textInput.trim() || callState === "processing"}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Send className="h-4 w-4" /> Send
            </button>
          </div>
        </div>

        <InspectorDrawer
          run={run}
          logs={logs}
          metrics={lastMetrics}
          open={inspectorOpen}
          onToggle={() => setInspectorOpen((o) => !o)}
        />
      </section>

      <aside className="hidden w-[348px] shrink-0 overflow-y-auto border-l border-slate-200 bg-[#EEF2F7] px-4 py-5 xl:flex xl:flex-col xl:items-center dark:border-slate-800 dark:bg-[#0B111E]">
        <SmartphoneDialer {...dialerProps} />
      </aside>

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
