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
import { InspectorDrawer, type VoiceDebugSnapshot } from "../components/InspectorDrawer";
import { SmartphoneDialer } from "../components/SmartphoneDialer";
import { InitialAvatar, StatusBadge } from "../components/StatusBadge";
import { detectDisplayLanguage } from "../lib/audio";
import { AudioPlaybackManager, base64ToBlob } from "../lib/audioManager";
import {
  AUDIO_STATE_LABELS,
  IVR_STATE_LABELS,
  isIvrInCall,
  normalizeBackendIvrState,
  type AudioActivityState,
  type IvrWorkflowState,
} from "../lib/callMachine";
import { ContinuousVoiceListener, type MicDiagnostics } from "../lib/vadListener";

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
  { label: "Problem only", text: "My AC is not cooling properly" },
  { label: "Landmark only", text: "Near Metro Gate 2" },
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

const DEFAULT_MIC_DIAG: MicDiagnostics = {
  permission: "unknown",
  trackStatus: "inactive",
  deviceLabel: "Default",
  recognitionActive: false,
  sttLanguage: "en-IN",
  lastError: null,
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

  // Strictly separated IVR workflow state vs audio/mic activity state
  const [ivrState, setIvrState] = useState<IvrWorkflowState>("IDLE");
  const [audioState, setAudioState] = useState<AudioActivityState>("IDLE");
  const [selectedLanguage, setSelectedLanguage] = useState<string | null>(null);

  const [durationSec, setDurationSec] = useState(0);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [textInput, setTextInput] = useState("");
  const [partialTranscript, setPartialTranscript] = useState("");
  const [lastFinalTranscript, setLastFinalTranscript] = useState("");
  const [lastBackendStatus, setLastBackendStatus] = useState("idle");
  const [error, setError] = useState<string | null>(null);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [micLevel, setMicLevel] = useState(0);
  const [micDiag, setMicDiag] = useState<MicDiagnostics>(DEFAULT_MIC_DIAG);
  const [audioProgress, setAudioProgress] = useState(0);
  const [audioPlaybackStatus, setAudioPlaybackStatus] = useState("idle");
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);
  const [ttsMeta, setTtsMeta] = useState({ provider: "browser", model: "web-speech-synthesis", voice: "default" });
  const [sttProviderActual, setSttProviderActual] = useState("browser");
  const [transportMode, setTransportMode] = useState<"ws" | "rest">("rest");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [mobileInboxOpen, setMobileInboxOpen] = useState(false);
  const [mobilePhoneOpen, setMobilePhoneOpen] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const audioMgrRef = useRef<AudioPlaybackManager>(new AudioPlaybackManager());
  const vadRef = useRef<ContinuousVoiceListener>(new ContinuousVoiceListener());
  const wsRef = useRef<WebSocket | null>(null);
  const wsChunksRef = useRef<
    Record<string, { mime: string; chunks: string[]; provider: string; model: string; voice: string; cached: boolean; latency: number }>
  >({});

  // Refs prevent stale closures across async mic/WS/audio callbacks
  const ivrStateRef = useRef<IvrWorkflowState>("IDLE");
  const audioStateRef = useRef<AudioActivityState>("IDLE");
  const selectedLangRef = useRef<string | null>(null);
  const runRef = useRef<RunState | null>(null);
  const prefsRef = useRef<VoicePrefs>(voicePrefs);
  const pendingEndAfterAudioRef = useRef(false);
  const micStartedRef = useRef(false);

  const run = runsByVisit[selectedVisitId] || null;
  const activeVisit = visits.find((v) => v.id === selectedVisitId) || visits[0] || null;
  const inCall = isIvrInCall(ivrState);

  ivrStateRef.current = ivrState;
  audioStateRef.current = audioState;
  selectedLangRef.current = selectedLanguage;
  runRef.current = run;
  prefsRef.current = voicePrefs;

  useEffect(() => {
    if (initialVisitId) setSelectedVisitId(initialVisitId);
  }, [initialVisitId]);

  // Fetch actual backend-configured voice providers once for honest diagnostics
  useEffect(() => {
    api
      .voiceProviders()
      .then((info) => {
        const activeTts = info.tts.providers.find((p) => p.id === info.tts.active_default);
        setTtsMeta({
          provider: info.tts.active_default || "browser",
          model: activeTts?.model || "web-speech-synthesis",
          voice: activeTts?.voices?.[0]?.id || "default",
        });
        setSttProviderActual(info.stt.active_default || "browser");
      })
      .catch(() => {});
  }, []);

  // Sync volume, speed, mute, and speaker settings
  useEffect(() => {
    const mgr = audioMgrRef.current;
    mgr.setVolume(voicePrefs.volume);
    mgr.setMuted(voicePrefs.muted);
    mgr.setSpeakerOn(speakerOn);
    mgr.setSpeed(voicePrefs.speed);
    if (inCall) {
      const shouldPause =
        voicePrefs.muted ||
        audioState === "ON_HOLD" ||
        (audioState === "SPEAKING" && !voicePrefs.allowBargeIn) ||
        audioState === "PROCESSING";
      vadRef.current.setPaused(shouldPause);
      if (voicePrefs.muted && audioState === "LISTENING") {
        setAudioState("MUTED");
      } else if (!voicePrefs.muted && audioState === "MUTED" && voicePrefs.continuousListening) {
        setAudioState("LISTENING");
      }
    }
  }, [voicePrefs.volume, voicePrefs.muted, voicePrefs.speed, voicePrefs.allowBargeIn, voicePrefs.continuousListening, speakerOn, inCall, audioState]);

  // Wire centralized audio playback queue callbacks (turn-based echo prevention + safe auto-resume)
  useEffect(() => {
    const mgr = audioMgrRef.current;
    mgr.setCallbacks({
      onStart: (id) => {
        setPlayingMsgId(id);
        setAudioPlaybackStatus("playing");
        if (!prefsRef.current.allowBargeIn) {
          vadRef.current.setPaused(true);
        }
        if (isIvrInCall(ivrStateRef.current)) {
          setAudioState("SPEAKING");
        }
      },
      onProgress: (p) => setAudioProgress(p),
      onComplete: () => {
        setPlayingMsgId(null);
        setAudioPlaybackStatus("idle");
      },
      onVoiceResolved: (voiceName, voiceLang) => {
        setTtsMeta((prev) => ({
          ...prev,
          voice: `${voiceName} (${voiceLang})`,
        }));
      },
      onQueueEmpty: () => {
        setPlayingMsgId(null);
        setAudioProgress(0);
        setAudioPlaybackStatus("idle");
        if (pendingEndAfterAudioRef.current) {
          pendingEndAfterAudioRef.current = false;
          finalizeEndCall("ENDED");
          return;
        }
        resumeListeningIfAllowed();
      },
      onError: (msg) => {
        setError(msg);
        setAudioPlaybackStatus("error");
        setPlayingMsgId(null);
        // Never leave the call stuck after a playback failure
        if (pendingEndAfterAudioRef.current) {
          pendingEndAfterAudioRef.current = false;
          finalizeEndCall("ENDED");
          return;
        }
        resumeListeningIfAllowed();
      },
    });

    return () => {
      mgr.stopAll();
      vadRef.current.stop();
      wsRef.current?.close();
    };
  }, []);

  // Call duration timer
  useEffect(() => {
    if (!inCall || audioState === "ON_HOLD") return;
    const t = setInterval(() => setDurationSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [inCall, audioState]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [run?.messages.length, partialTranscript, audioState]);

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

  function resumeListeningIfAllowed() {
    if (!isIvrInCall(ivrStateRef.current) || audioStateRef.current === "ON_HOLD") return;
    if (prefsRef.current.muted) {
      setAudioState("MUTED");
      vadRef.current.setPaused(true);
      return;
    }
    if (prefsRef.current.continuousListening) {
      setAudioState("LISTENING");
      if (micStartedRef.current) {
        vadRef.current.setPaused(false);
      } else {
        void startMicIfEnabled(false);
      }
    } else {
      setAudioState("IDLE");
    }
  }

  function applyBackendState(state: RunState) {
    setRunsByVisit((prev) => ({ ...prev, [state.visit_id]: state }));
    runRef.current = state;
    const nextIvr = normalizeBackendIvrState(state.ivr_state);
    setIvrState(nextIvr);
    ivrStateRef.current = nextIvr;

    const nextLang = state.selected_language || null;
    if (nextLang !== selectedLangRef.current) {
      setSelectedLanguage(nextLang);
      selectedLangRef.current = nextLang;
      if (nextLang) {
        vadRef.current.setLanguage(nextLang);
      }
    }

    setLastBackendStatus(`${nextIvr} (${state.status})`);
    if (["completed", "handoff_pending", "opted_out", "retry_pending"].includes(state.status)) {
      pendingEndAfterAudioRef.current = true;
    }
    onDataChanged();
  }

  function finalizeEndCall(nextIvr: IvrWorkflowState = "ENDED", nextAudio: AudioActivityState = "IDLE") {
    audioMgrRef.current.stopAll();
    vadRef.current.stop();
    micStartedRef.current = false;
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
    setAudioPlaybackStatus("stopped");
    setIvrState(nextIvr);
    ivrStateRef.current = nextIvr;
    setAudioState(nextAudio);
    audioStateRef.current = nextAudio;
  }

  function resolveEffectiveVoiceLang(fallback?: string | null): string {
    if (selectedLangRef.current === "hi") return "hi-IN";
    if (selectedLangRef.current === "en") return "en-IN";
    if (prefsRef.current.language && prefsRef.current.language !== "auto") return prefsRef.current.language;
    if (fallback === "hi") return "hi-IN";
    return "en-IN";
  }

  async function autoSpeakResponse(msgId: string, text: string, lang: string) {
    if (!prefsRef.current.autoSpeak || !text.trim()) {
      if (pendingEndAfterAudioRef.current) {
        pendingEndAfterAudioRef.current = false;
        finalizeEndCall("ENDED");
      } else {
        resumeListeningIfAllowed();
      }
      return;
    }
    try {
      const tts = await api.voiceTTS({
        text,
        provider: prefsRef.current.ttsProvider,
        language: selectedLangRef.current || prefsRef.current.language || lang,
        voice_id: prefsRef.current.voiceId || undefined,
        speed: prefsRef.current.speed,
      });
      setTtsMeta({
        provider: tts.provider,
        model: tts.model,
        voice: tts.voice || "default",
      });
      setLastMetrics((prev) => ({
        stt_ms: prev?.stt_ms || 0,
        agent_ms: prev?.agent_ms || 0,
        tts_ms: tts.latency_ms,
        total_ms: (prev?.stt_ms || 0) + (prev?.agent_ms || 0) + tts.latency_ms,
        tts_provider: tts.provider,
        cached: tts.cached,
      }));
      const blob =
        tts.audio_base64 && !tts.fallback_to_browser ? base64ToBlob(tts.audio_base64, tts.mime_type) : null;
      audioMgrRef.current.enqueue({
        id: msgId,
        text: tts.spoken_text || text,
        language: lang,
        audioBytes: blob,
      });
    } catch {
      setTtsMeta({ provider: "browser", model: "web-speech-synthesis (fallback)", voice: "default" });
      audioMgrRef.current.enqueue({ id: msgId, text, language: lang });
    }
  }

  async function startMicIfEnabled(startPaused: boolean) {
    if (!prefsRef.current.continuousListening) return;
    vadRef.current.setCallbacks({
      onLevel: (lvl) => setMicLevel(lvl),
      onDiagnostics: (diag) => setMicDiag(diag),
      onSpeechStart: () => {
        if (prefsRef.current.allowBargeIn && audioMgrRef.current.isPlaying()) {
          audioMgrRef.current.stopAll();
        }
        if (isIvrInCall(ivrStateRef.current) && audioStateRef.current !== "ON_HOLD" && audioStateRef.current !== "PROCESSING") {
          setAudioState("CUSTOMER_SPEAKING");
        }
      },
      onSpeechEnd: () => {
        if (audioStateRef.current === "CUSTOMER_SPEAKING") {
          setAudioState("TRANSCRIBING");
        }
      },
      onPartialTranscript: (txt) => {
        setPartialTranscript(txt);
        if (isIvrInCall(ivrStateRef.current) && audioStateRef.current !== "PROCESSING") {
          setAudioState("CUSTOMER_SPEAKING");
        }
      },
      onFinalTranscript: (txt) => {
        const cleaned = txt.trim();
        setPartialTranscript("");
        if (!cleaned) return;
        setLastFinalTranscript(cleaned);
        if (runRef.current && isIvrInCall(ivrStateRef.current) && audioStateRef.current !== "PROCESSING") {
          void sendCustomerText(cleaned);
        }
      },
      onError: (msg) => {
        setError(msg);
        setAudioState("ERROR");
      },
    });
    const ok = await vadRef.current.start(
      {
        deviceId: prefsRef.current.micDeviceId || undefined,
        silenceMs: prefsRef.current.silenceMs,
        energyThreshold: prefsRef.current.energyThreshold,
        language: resolveEffectiveVoiceLang(null),
      },
      false,
      startPaused
    );
    micStartedRef.current = ok;
    if (ok && !startPaused && isIvrInCall(ivrStateRef.current) && !prefsRef.current.muted) {
      setAudioState("LISTENING");
    }
  }

  function selectVisit(vid: number) {
    finalizeEndCall("IDLE", "IDLE");
    setSelectedVisitId(vid);
    setError(null);
    setLastKey(null);
    setSelectedLanguage(null);
    selectedLangRef.current = null;
    setLastFinalTranscript("");
    setMobileInboxOpen(false);
    const existing = runsByVisit[vid];
    if (existing) {
      audioMgrRef.current.markHistoricalAsPlayed(existing.messages.map((_, i) => `${existing.run_id}:m${i + 1}`));
      setIvrState(normalizeBackendIvrState(existing.ivr_state));
      setSelectedLanguage(existing.selected_language || null);
      setAudioState(existing.status === "retry_pending" ? "NO_ANSWER" : "IDLE");
    } else {
      setDurationSec(0);
      setIvrState("IDLE");
      setAudioState("IDLE");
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
              setIvrState("RINGING");
            } else if (msg.event === "call.connected") {
              setIvrState("LANGUAGE_SELECTION");
              ivrStateRef.current = "LANGUAGE_SELECTION";
              // Start mic paused if greeting is about to play automatically
              void startMicIfEnabled(prefsRef.current.autoSpeak);
            } else if (msg.event === "agent.processing") {
              setAudioState("PROCESSING");
              vadRef.current.setPaused(true);
            } else if (msg.event === "agent.response") {
              const state = msg.state as RunState;
              applyBackendState(state);
              if (msg.metrics) setLastMetrics(msg.metrics);
              if (!prefsRef.current.autoSpeak) {
                if (pendingEndAfterAudioRef.current) {
                  pendingEndAfterAudioRef.current = false;
                  finalizeEndCall("ENDED");
                } else {
                  resumeListeningIfAllowed();
                }
              }
            } else if (msg.event === "audio.started") {
              setTtsMeta({
                provider: msg.provider || "browser",
                model: msg.model || "web-speech-synthesis",
                voice: msg.voice || "default",
              });
              wsChunksRef.current[msg.message_id] = {
                mime: msg.mime_type || "audio/mpeg",
                chunks: [],
                provider: msg.provider,
                model: msg.model || "",
                voice: msg.voice || "",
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
                  language: resolveEffectiveVoiceLang(null),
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
                  language: resolveEffectiveVoiceLang(null),
                  audioBytes: blob,
                });
              }
              delete wsChunksRef.current[msg.message_id];
            } else if (msg.event === "call.error") {
              setError(msg.detail || "Call session error");
              setAudioState("ERROR");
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
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    pendingEndAfterAudioRef.current = false;
    setError(null);
    setLastKey(null);
    setSelectedLanguage(null);
    selectedLangRef.current = null;
    setPartialTranscript("");
    setLastFinalTranscript("");
    setDurationSec(0);
    setIvrState("RINGING");
    ivrStateRef.current = "RINGING";
    setAudioState("IDLE");
    audioStateRef.current = "IDLE";

    const wsOk = await attachWebSocket(activeVisit.id);
    if (wsOk) return;

    setTransportMode("rest");
    setIvrState("CONNECTING");
    try {
      const t0 = performance.now();
      const state = await api.startRun(activeVisit.id);
      const agentMs = Math.round(performance.now() - t0);
      setLastMetrics({ stt_ms: 0, agent_ms: agentMs, tts_ms: 0, total_ms: agentMs });
      applyBackendState(state);

      if (state.status !== "opted_out") {
        void startMicIfEnabled(prefsRef.current.autoSpeak);
      }
      await autoSpeakResponse(`${state.run_id}:m${state.messages.length}`, state.next_prompt, "en-IN");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to start call");
      setIvrState("ERROR");
      setAudioState("ERROR");
    }
  }

  async function handleKeypad(digit: string) {
    if (!run || !activeVisit) return;
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    vadRef.current.setPaused(true);
    setError(null);
    setLastKey(digit);
    setAudioState("PROCESSING");

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "dtmf",
          run_id: run.run_id,
          digit,
          demo_live_key: getOperatorHeader("live") || undefined,
          voice: {
            tts_provider: prefsRef.current.ttsProvider,
            language: selectedLangRef.current || prefsRef.current.language,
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
      applyBackendState(state);
      await autoSpeakResponse(
        `${state.run_id}:m${state.messages.length}`,
        state.next_prompt,
        resolveEffectiveVoiceLang(state.selected_language)
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send keypad input");
      setAudioState("ERROR");
    }
  }

  async function handleNoAnswer() {
    if (!activeVisit) return;
    finalizeEndCall("ENDED", "PROCESSING");
    setError(null);
    try {
      const current = run || (await api.startRun(activeVisit.id));
      const state = await api.submitResponse(current.run_id, { input_type: "no_answer" });
      applyBackendState(state);
      setIvrState("ENDED");
      setAudioState("NO_ANSWER");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to record no answer");
      setIvrState("ERROR");
      setAudioState("ERROR");
    }
  }

  async function sendCustomerText(custom?: string) {
    if (!runRef.current || !activeVisit) return;
    const msg = (custom ?? textInput).trim();
    if (!msg) return;
    audioMgrRef.current.unlock();
    audioMgrRef.current.stopAll();
    vadRef.current.setPaused(true);
    setError(null);
    setPartialTranscript("");
    setLastFinalTranscript(msg);
    setAudioState("PROCESSING");
    if (!custom) setTextInput("");

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "transcript",
          run_id: runRef.current.run_id,
          text: msg,
          demo_live_key: getOperatorHeader("live") || undefined,
          voice: {
            tts_provider: prefsRef.current.ttsProvider,
            language: selectedLangRef.current || prefsRef.current.language,
            voice_id: prefsRef.current.voiceId || undefined,
            speed: prefsRef.current.speed,
          },
        })
      );
      return;
    }

    try {
      const t0 = performance.now();
      const state = await api.submitResponse(runRef.current.run_id, { input_type: "text", value: msg });
      const agentMs = Math.round(performance.now() - t0);
      setLastMetrics({ stt_ms: 0, agent_ms: agentMs, tts_ms: 0, total_ms: agentMs });
      applyBackendState(state);
      await autoSpeakResponse(
        `${state.run_id}:m${state.messages.length}`,
        state.next_prompt,
        resolveEffectiveVoiceLang(state.selected_language)
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to send message");
      setAudioState("ERROR");
    }
  }

  async function handleAcceptSlot(slotId: number) {
    if (!run || !activeVisit) return;
    audioMgrRef.current.unlock();
    vadRef.current.setPaused(true);
    setError(null);
    setAudioState("PROCESSING");
    try {
      const state = await api.submitResponse(run.run_id, { input_type: "accept_slot", slot_id: slotId });
      applyBackendState(state);
      pendingEndAfterAudioRef.current = true;
      await autoSpeakResponse(
        `${state.run_id}:m${state.messages.length}`,
        state.next_prompt,
        resolveEffectiveVoiceLang(state.selected_language)
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to accept slot");
      setAudioState("ERROR");
    }
  }

  function toggleHold() {
    if (audioState === "ON_HOLD") {
      resumeListeningIfAllowed();
    } else {
      audioMgrRef.current.stopAll();
      vadRef.current.setPaused(true);
      setAudioState("ON_HOLD");
    }
  }

  function replayMessage(msgId: string, text: string) {
    audioMgrRef.current.unlock();
    if (playingMsgId === msgId) {
      audioMgrRef.current.stopAll();
      setPlayingMsgId(null);
      return;
    }
    const langForReplay = /[\u0900-\u097F]/.test(text) ? "hi-IN" : resolveEffectiveVoiceLang(selectedLanguage);
    audioMgrRef.current.enqueue({
      id: msgId,
      text,
      language: langForReplay,
      isReplay: true,
    });
  }

  const slotLabel = activeVisit?.slot ? `${activeVisit.slot.start_time}–${activeVisit.slot.end_time}` : "No active slot";

  const voiceDebug: VoiceDebugSnapshot = {
    sessionId: run?.run_id || getDemoSessionId(),
    ivrState,
    audioState,
    selectedLanguage,
    mic: micDiag,
    micLevel,
    lastPartial: partialTranscript,
    lastFinal: lastFinalTranscript,
    lastBackendStatus,
    ttsProvider: ttsMeta.provider,
    ttsModel: ttsMeta.model,
    ttsVoice: ttsMeta.voice,
    sttProvider: sttProviderActual,
    audioPlaybackStatus,
  };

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
    ivrState,
    audioState,
    selectedLanguage,
    micPermission: micDiag.permission,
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
    onSimulateIncoming: () => {
      setIvrState("RINGING");
      setAudioState("IDLE");
    },
    onAnswerIncoming: startCall,
    onEndCall: () => finalizeEndCall("ENDED"),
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
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                  {IVR_STATE_LABELS[ivrState]}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {AUDIO_STATE_LABELS[audioState]}
                </span>
                {activeVisit?.do_not_call && <StatusBadge value="opted_out" />}
              </div>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {activeVisit
                  ? `${activeVisit.appliance.replace(/_/g, " ")} · ${activeVisit.slot?.technician || "Unassigned"} (${slotLabel}) · ${transportMode.toUpperCase()}${selectedLanguage ? ` · ${selectedLanguage.toUpperCase()}` : ""}`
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
                Press Call to hear the bilingual greeting (1 for English, 2 for Hindi). Once you choose a language, continuous hands-free microphone listening begins automatically after every AI response.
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

              {audioState === "PROCESSING" && (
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

        {/* Manual text fallback & context-aware quick buttons */}
        <div className="border-t border-slate-200 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {ivrState === "LANGUAGE_SELECTION" && (
              <>
                <button
                  disabled={!run || audioState === "PROCESSING"}
                  onClick={() => handleKeypad("1")}
                  className="whitespace-nowrap rounded-full border border-blue-400 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-200"
                >
                  1 — English
                </button>
                <button
                  disabled={!run || audioState === "PROCESSING"}
                  onClick={() => handleKeypad("2")}
                  className="whitespace-nowrap rounded-full border border-blue-400 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-40 dark:bg-blue-950/60 dark:text-blue-200"
                >
                  2 — हिंदी (Hindi)
                </button>
              </>
            )}
            {QUICK_INPUTS.map((q) => (
              <button
                key={q.label}
                disabled={!run || audioState === "PROCESSING"}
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
                audioState === "LISTENING"
                  ? "Hands-free mic listening… or type fallback here"
                  : ivrState === "LANGUAGE_SELECTION"
                  ? "Say or type English / Hindi (or press 1 / 2)…"
                  : "Type English, Hindi (देवनागरी), or Hinglish fallback…"
              }
              disabled={!run || audioState === "PROCESSING"}
              className="flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-blue-500 focus:bg-white focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <button
              onClick={onToggleMute}
              disabled={!inCall}
              title={voicePrefs.muted ? "Unmute microphone" : "Mute microphone"}
              className={`rounded-md border p-2 transition-colors disabled:opacity-40 ${
                voicePrefs.muted
                  ? "border-amber-400 bg-amber-50 text-amber-700 dark:bg-amber-950/50"
                  : audioState === "LISTENING" || audioState === "CUSTOMER_SPEAKING"
                  ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {voicePrefs.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              onClick={() => sendCustomerText()}
              disabled={!run || !textInput.trim() || audioState === "PROCESSING"}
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
          voiceDebug={voiceDebug}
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
