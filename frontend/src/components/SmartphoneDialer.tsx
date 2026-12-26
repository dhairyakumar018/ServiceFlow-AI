import { useEffect, useState } from "react";
import {
  Battery,
  Grid3X3,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Play,
  Signal,
  Volume2,
  VolumeX,
  Wifi,
} from "lucide-react";
import { playDtmfTone, playRingPulse } from "../lib/audio";
import {
  AUDIO_STATE_LABELS,
  IVR_STATE_LABELS,
  canAcceptDtmfForIvr,
  canHoldForIvr,
  getKeypadContextHint,
  isIvrInCall,
  type AudioActivityState,
  type IvrWorkflowState,
} from "../lib/callMachine";
import { getInitials } from "./StatusBadge";

const DIALER_KEYS: Array<{ digit: string; sub: string }> = [
  { digit: "1", sub: "" },
  { digit: "2", sub: "ABC" },
  { digit: "3", sub: "DEF" },
  { digit: "4", sub: "GHI" },
  { digit: "5", sub: "JKL" },
  { digit: "6", sub: "MNO" },
  { digit: "7", sub: "PQRS" },
  { digit: "8", sub: "TUV" },
  { digit: "9", sub: "WXYZ" },
  { digit: "*", sub: "" },
  { digit: "0", sub: "+" },
  { digit: "#", sub: "" },
];

interface Props {
  customerName: string;
  appliance: string;
  slotLabel: string;
  ivrState: IvrWorkflowState;
  audioState: AudioActivityState;
  selectedLanguage: string | null;
  micPermission: "unknown" | "granted" | "denied";
  durationSec: number;
  muted: boolean;
  speakerOn: boolean;
  dtmfEnabled: boolean;
  ringEnabled: boolean;
  micLevel: number;
  audioProgress: number;
  errorText?: string | null;
  lastKey?: string | null;
  onStartCall: () => void;
  onSimulateIncoming: () => void;
  onAnswerIncoming: () => void;
  onEndCall: () => void;
  onKeypadPress: (digit: string) => void;
  onNoAnswer: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onToggleHold: () => void;
}

function formatClock(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function formatDuration(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function keyHint(digit: string, ivr: IvrWorkflowState): string {
  if (ivr === "LANGUAGE_SELECTION") {
    if (digit === "1") return "ENGLISH";
    if (digit === "2") return "HINDI";
  }
  if (ivr === "APPOINTMENT_SELECTION") {
    if (digit === "1") return "CONFIRM";
    if (digit === "2") return "CANCEL";
    if (digit === "3") return "RESCHED";
  }
  return "";
}

const AUDIO_COLOR: Record<AudioActivityState, string> = {
  IDLE: "text-slate-400",
  SPEAKING: "text-sky-300",
  LISTENING: "text-emerald-400",
  CUSTOMER_SPEAKING: "text-emerald-300",
  TRANSCRIBING: "text-blue-300",
  PROCESSING: "text-blue-300",
  MUTED: "text-amber-300",
  ON_HOLD: "text-amber-300",
  NO_ANSWER: "text-amber-300",
  ERROR: "text-rose-400",
};

export function SmartphoneDialer({
  customerName,
  appliance,
  slotLabel,
  ivrState,
  audioState,
  selectedLanguage,
  micPermission,
  durationSec,
  muted,
  speakerOn,
  dtmfEnabled,
  ringEnabled,
  micLevel,
  audioProgress,
  errorText,
  lastKey,
  onStartCall,
  onSimulateIncoming,
  onAnswerIncoming,
  onEndCall,
  onKeypadPress,
  onNoAnswer,
  onToggleMute,
  onToggleSpeaker,
  onToggleHold,
}: Props) {
  const [clock, setClock] = useState(formatClock);
  const [showKeypad, setShowKeypad] = useState(true);
  const [pressedKey, setPressedKey] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setClock(formatClock()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (ivrState !== "RINGING") return;
    playRingPulse(ringEnabled);
    const t = setInterval(() => playRingPulse(ringEnabled), 1900);
    return () => clearInterval(t);
  }, [ivrState, ringEnabled]);

  const inCall = isIvrInCall(ivrState);
  const dtmfEnabledNow = canAcceptDtmfForIvr(ivrState) && audioState !== "PROCESSING";
  const holdAllowed = canHoldForIvr(ivrState);
  const islandExpanded =
    audioState === "SPEAKING" ||
    audioState === "CUSTOMER_SPEAKING" ||
    audioState === "PROCESSING" ||
    ivrState === "RINGING" ||
    micLevel > 0.08;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (dtmfEnabledNow && /^[0-9*#]$/.test(e.key)) handleDigit(e.key);
      else if (inCall && e.key === "Escape") onEndCall();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function handleDigit(digit: string) {
    playDtmfTone(digit, dtmfEnabled);
    setPressedKey(digit);
    setTimeout(() => setPressedKey(null), 150);
    onKeypadPress(digit);
  }

  const contextHint = getKeypadContextHint(ivrState);

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-full max-w-[312px] rounded-[42px] border-[3px] border-slate-700 bg-[#05070B] p-2.5 shadow-[0_18px_45px_-12px_rgba(2,6,23,0.55)] ring-1 ring-white/10">
        <span className="pointer-events-none absolute -left-[5px] top-24 h-7 w-[3px] rounded-l bg-slate-600" />
        <span className="pointer-events-none absolute -left-[5px] top-36 h-12 w-[3px] rounded-l bg-slate-600" />
        <span className="pointer-events-none absolute -right-[5px] top-32 h-14 w-[3px] rounded-r bg-slate-600" />

        <div className="flex min-h-[622px] flex-col justify-between overflow-hidden rounded-[33px] bg-[#080C15] px-4 pb-5 pt-2.5 text-white">
          {/* Status bar & Dynamic Island */}
          <div>
            <div className="relative flex items-center justify-between px-1.5 text-[11px] font-medium text-slate-200">
              <span className="tabular-nums">{clock}</span>
              <div
                className={`absolute left-1/2 top-0 flex -translate-x-1/2 items-center justify-center rounded-full bg-black transition-all duration-300 ${
                  islandExpanded ? "h-[24px] w-[114px] px-2.5" : "h-[22px] w-[82px]"
                }`}
              >
                {islandExpanded ? (
                  <div className="flex w-full items-center justify-between">
                    <span className={`h-1.5 w-1.5 rounded-full ${audioState === "SPEAKING" ? "bg-sky-400" : "bg-emerald-400"}`} />
                    <LiveBars level={audioState === "SPEAKING" ? 0.72 : Math.max(0.15, micLevel)} active={true} />
                  </div>
                ) : (
                  <span className="ml-auto mr-2 h-2 w-2 rounded-full bg-slate-800 ring-1 ring-slate-700" />
                )}
              </div>
              <div className="flex items-center gap-1 text-slate-300">
                <Signal className="h-3 w-3" />
                <Wifi className="h-3 w-3" />
                <Battery className="h-3.5 w-3.5" />
              </div>
            </div>

            {/* Simulation & Mic Permission Pills */}
            <div className="mt-3.5 flex items-center justify-center gap-1.5">
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.11em] text-amber-300">
                Simulated Call
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[9px] font-medium ${
                  micPermission === "granted"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : micPermission === "denied"
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    : "border-white/10 bg-white/5 text-slate-400"
                }`}
              >
                Mic: {micPermission}
              </span>
            </div>

            {/* Contact Header */}
            <div className="mt-3 flex flex-col items-center text-center">
              <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-slate-800/90 text-lg font-semibold text-white ring-1 ring-white/10">
                {getInitials(customerName || "SF")}
                {(audioState === "SPEAKING" || ivrState === "RINGING") && (
                  <span className="absolute -inset-1 rounded-full border border-sky-400/50 animate-ping" />
                )}
              </div>
              <h3 className="mt-2 text-[15px] font-semibold tracking-tight text-white">{customerName}</h3>
              <p className="text-[10.5px] text-slate-400">
                {appliance.replace(/_/g, " ")} · {slotLabel}
                {selectedLanguage ? ` · ${selectedLanguage.toUpperCase()}` : ""}
              </p>

              {/* Separated IVR Workflow State + Live Audio State */}
              <div className="mt-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-blue-300">
                {IVR_STATE_LABELS[ivrState]}
              </div>
              <div className={`mt-0.5 flex items-center gap-1.5 text-[11px] font-medium ${AUDIO_COLOR[audioState]}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${audioState === "LISTENING" || audioState === "CUSTOMER_SPEAKING" ? "bg-emerald-400 animate-pulse" : audioState === "SPEAKING" ? "bg-sky-400 animate-pulse" : audioState === "ERROR" ? "bg-rose-400" : "bg-slate-500"}`} />
                <span>{AUDIO_STATE_LABELS[audioState]}</span>
              </div>

              {inCall && (
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-300">
                  {formatDuration(durationSec)}
                </div>
              )}

              {audioState === "SPEAKING" && (
                <div className="mt-2 h-1 w-40 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-sky-400 transition-all duration-150"
                    style={{ width: `${Math.max(8, Math.round(audioProgress * 100))}%` }}
                  />
                </div>
              )}

              {(audioState === "LISTENING" || audioState === "CUSTOMER_SPEAKING") && !muted && (
                <div className="mt-2">
                  <LiveBars level={micLevel} active={micLevel > 0.04} color="bg-emerald-400" />
                </div>
              )}

              {audioState === "ERROR" && errorText && (
                <p className="mt-1.5 max-w-[240px] truncate rounded bg-rose-950/60 px-2 py-0.5 text-[10px] text-rose-300">
                  {errorText}
                </p>
              )}
            </div>
          </div>

          {/* Context-Aware 12-Key DTMF Dialer */}
          <div className="my-2">
            <div className="mb-1.5 flex items-center justify-between px-1 text-[10px] font-medium text-slate-300">
              <span className="truncate">{contextHint}</span>
              {lastKey && <span className="font-mono text-blue-300">#{lastKey}</span>}
            </div>
            {showKeypad ? (
              <div className="grid grid-cols-3 gap-x-4 gap-y-2 px-2">
                {DIALER_KEYS.map(({ digit, sub }) => {
                  const isPressed = pressedKey === digit;
                  const hint = keyHint(digit, ivrState);
                  return (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleDigit(digit)}
                      disabled={!dtmfEnabledNow}
                      title={hint ? `${digit} — ${hint}` : `Press ${digit}`}
                      className={`flex h-[50px] flex-col items-center justify-center rounded-full border transition-all duration-100 ${
                        isPressed
                          ? "scale-95 border-blue-400 bg-blue-600/80 text-white"
                          : !dtmfEnabledNow
                          ? "cursor-not-allowed border-white/5 bg-white/[0.04] text-slate-500"
                          : hint
                          ? "border-blue-400/35 bg-blue-500/15 text-white hover:bg-blue-500/30 active:scale-95"
                          : "border-white/10 bg-white/[0.09] text-white hover:bg-white/[0.17] active:scale-95"
                      }`}
                    >
                      <span className="text-[19px] font-medium leading-none">{digit}</span>
                      <span className={`mt-0.5 text-[8px] font-semibold tracking-[0.12em] ${hint ? "text-blue-200" : "text-slate-400"}`}>
                        {hint || sub || "\u00A0"}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex h-[220px] flex-col items-center justify-center rounded-2xl border border-white/5 bg-white/[0.02] px-4 text-center">
                <LiveBars level={audioState === "SPEAKING" ? 0.68 : micLevel} active={inCall} />
                <p className="mt-3 text-xs text-slate-400">
                  {audioState === "ON_HOLD" ? "Call paused on hold." : "Hands-free voice mode active."}
                </p>
              </div>
            )}
          </div>

          {/* Bottom Controls */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-4 gap-2 px-1">
              <ControlBtn active={muted} disabled={!inCall} onClick={onToggleMute} label={muted ? "Unmute" : "Mute"}>
                {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </ControlBtn>
              <ControlBtn active={speakerOn} onClick={onToggleSpeaker} label="Speaker">
                {speakerOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </ControlBtn>
              <ControlBtn
                active={audioState === "ON_HOLD"}
                disabled={!holdAllowed}
                onClick={onToggleHold}
                label={audioState === "ON_HOLD" ? "Resume" : "Hold"}
              >
                {audioState === "ON_HOLD" ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
              </ControlBtn>
              <ControlBtn active={showKeypad} onClick={() => setShowKeypad((s) => !s)} label="Keypad">
                <Grid3X3 className="h-4 w-4" />
              </ControlBtn>
            </div>

            {ivrState === "RINGING" && audioState === "IDLE" ? (
              <div className="flex items-center justify-center gap-6">
                <button
                  type="button"
                  onClick={onNoAnswer}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg hover:bg-rose-500 active:scale-95"
                  title="Decline / No answer"
                >
                  <PhoneOff className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={onAnswerIncoming}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg hover:bg-emerald-400 active:scale-95"
                  title="Answer simulated incoming call"
                >
                  <PhoneIncoming className="h-5 w-5" />
                </button>
              </div>
            ) : inCall ? (
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onNoAnswer}
                  disabled={audioState === "PROCESSING"}
                  className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
                >
                  No Answer
                </button>
                <button
                  type="button"
                  onClick={onEndCall}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg hover:bg-rose-500 active:scale-95"
                  title="End simulated call (Esc)"
                >
                  <PhoneOff className="h-5 w-5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onSimulateIncoming}
                  className="rounded-full border border-white/15 bg-white/[0.06] px-3 py-2 text-[11px] font-medium text-slate-200 hover:bg-white/[0.12]"
                >
                  Ring Test
                </button>
                <button
                  type="button"
                  onClick={onStartCall}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg hover:bg-emerald-400 active:scale-95"
                  title="Start simulated voice call"
                >
                  <Phone className="h-5 w-5" />
                </button>
              </div>
            )}

            <div className="mx-auto h-1 w-28 rounded-full bg-white/20" />
          </div>
        </div>
      </div>
    </div>
  );
}

function ControlBtn({
  active,
  disabled,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex flex-col items-center gap-1 disabled:opacity-35"
    >
      <span
        className={`flex h-9 w-9 items-center justify-center rounded-full border transition-colors ${
          active
            ? "border-blue-400/60 bg-blue-500/20 text-blue-200"
            : "border-white/10 bg-white/[0.07] text-slate-300 hover:bg-white/[0.14]"
        }`}
      >
        {children}
      </span>
      <span className="text-[9.5px] text-slate-400">{label}</span>
    </button>
  );
}

function LiveBars({
  level,
  active,
  color = "bg-sky-400",
}: {
  level: number;
  active: boolean;
  color?: string;
}) {
  const weights = [0.45, 0.75, 1.0, 0.8, 0.55];
  return (
    <div className="flex h-5 items-center justify-center gap-[3px]">
      {weights.map((w, i) => {
        const px = active ? Math.max(4, Math.round(level * 20 * w)) : 4;
        return (
          <span
            key={i}
            style={{ height: `${px}px` }}
            className={`w-[2.5px] rounded-full transition-all duration-75 ${active ? color : "bg-slate-600"}`}
          />
        );
      })}
    </div>
  );
}
