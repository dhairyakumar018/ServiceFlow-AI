import { useEffect, useState } from "react";
import {
  Battery,
  Grid3X3,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Signal,
  Volume2,
  VolumeX,
  Wifi,
} from "lucide-react";
import { playDtmfTone, playRingPulse } from "../lib/audio";
import { getInitials } from "./StatusBadge";

export type PhoneScreenState =
  | "idle"
  | "incoming"
  | "connecting"
  | "active"
  | "keypad"
  | "processing"
  | "speaking"
  | "ended"
  | "no_answer"
  | "error";

const DIALER_KEYS: Array<{ digit: string; sub: string; hint?: string }> = [
  { digit: "1", sub: "", hint: "Confirm" },
  { digit: "2", sub: "ABC", hint: "Cancel" },
  { digit: "3", sub: "DEF", hint: "Resched" },
  { digit: "4", sub: "GHI" },
  { digit: "5", sub: "JKL" },
  { digit: "6", sub: "MNO" },
  { digit: "7", sub: "PQRS", hint: "Invalid" },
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
  phoneState: PhoneScreenState;
  durationSec: number;
  muted: boolean;
  speakerOn: boolean;
  listening: boolean;
  dtmfEnabled: boolean;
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
  onToggleMic: () => void;
}

function formatClock(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const STATE_META: Record<PhoneScreenState, { label: string; dot: string; text: string }> = {
  idle: { label: "Ready to simulate", dot: "bg-slate-400", text: "text-slate-400" },
  incoming: { label: "Incoming simulated call…", dot: "bg-emerald-400 animate-ping", text: "text-emerald-400" },
  connecting: { label: "Connecting to agent…", dot: "bg-amber-400 animate-pulse", text: "text-amber-300" },
  active: { label: "Simulated call active", dot: "bg-emerald-400", text: "text-emerald-400" },
  keypad: { label: "DTMF keypad active", dot: "bg-blue-400", text: "text-blue-300" },
  processing: { label: "Agent processing…", dot: "bg-blue-400 animate-pulse", text: "text-blue-300" },
  speaking: { label: "Agent speaking…", dot: "bg-sky-400 animate-pulse", text: "text-sky-300" },
  ended: { label: "Call ended", dot: "bg-slate-500", text: "text-slate-400" },
  no_answer: { label: "No answer recorded", dot: "bg-amber-400", text: "text-amber-300" },
  error: { label: "Connection error", dot: "bg-rose-400", text: "text-rose-400" },
};

export function SmartphoneDialer({
  customerName,
  appliance,
  slotLabel,
  phoneState,
  durationSec,
  muted,
  speakerOn,
  listening,
  dtmfEnabled,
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
  onToggleMic,
}: Props) {
  const [clock, setClock] = useState(formatClock);
  const [showKeypad, setShowKeypad] = useState(true);
  const [pressedKey, setPressedKey] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setClock(formatClock()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (phoneState !== "incoming") return;
    playRingPulse(dtmfEnabled);
    const t = setInterval(() => playRingPulse(dtmfEnabled), 1900);
    return () => clearInterval(t);
  }, [phoneState, dtmfEnabled]);

  const inCall = ["connecting", "active", "keypad", "processing", "speaking"].includes(phoneState);
  const meta = STATE_META[phoneState];
  const islandExpanded = phoneState === "speaking" || phoneState === "processing" || phoneState === "incoming" || listening;

  function handleDigit(digit: string) {
    playDtmfTone(digit, dtmfEnabled);
    setPressedKey(digit);
    setTimeout(() => setPressedKey(null), 160);
    onKeypadPress(digit);
  }

  return (
    <div className="flex flex-col items-center">
      {/* Realistic metallic smartphone bezel */}
      <div className="relative w-full max-w-[310px] rounded-[42px] border-[3px] border-slate-700 bg-[#05070B] p-2.5 shadow-[0_18px_45px_-12px_rgba(2,6,23,0.55)] ring-1 ring-white/10">
        {/* Subtle side buttons */}
        <span className="pointer-events-none absolute -left-[5px] top-24 h-7 w-[3px] rounded-l bg-slate-600" />
        <span className="pointer-events-none absolute -left-[5px] top-36 h-12 w-[3px] rounded-l bg-slate-600" />
        <span className="pointer-events-none absolute -right-[5px] top-32 h-14 w-[3px] rounded-r bg-slate-600" />

        {/* OLED Screen */}
        <div className="flex min-h-[600px] flex-col justify-between overflow-hidden rounded-[33px] bg-[#080C15] px-4 pb-5 pt-2.5 text-white">
          {/* Status Bar + Dynamic Island */}
          <div>
            <div className="relative flex items-center justify-between px-1.5 text-[11px] font-medium text-slate-200">
              <span className="tabular-nums">{clock}</span>
              {/* Dynamic Island */}
              <div
                className={`absolute left-1/2 top-0 flex -translate-x-1/2 items-center justify-center rounded-full bg-black transition-all duration-300 ${
                  islandExpanded ? "h-[24px] w-[112px] px-2.5" : "h-[22px] w-[82px]"
                }`}
              >
                {islandExpanded ? (
                  <div className="flex w-full items-center justify-between">
                    <span className={`h-1.5 w-1.5 rounded-full ${listening ? "bg-rose-400" : "bg-emerald-400"}`} />
                    <WaveformBars active={true} compact />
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

            {/* Simulation label */}
            <div className="mt-4 flex justify-center">
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-amber-300">
                Simulation · Virtual Line
              </span>
            </div>

            {/* Contact Header */}
            <div className="mt-4 flex flex-col items-center text-center">
              <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-slate-800/90 text-lg font-semibold text-white ring-1 ring-white/10">
                {getInitials(customerName || "SF")}
                {(phoneState === "speaking" || phoneState === "incoming") && (
                  <span className="absolute -inset-1 rounded-full border border-blue-400/50 animate-ping" />
                )}
              </div>
              <h3 className="mt-2.5 text-[16px] font-semibold tracking-tight text-white">{customerName}</h3>
              <p className="text-[11px] text-slate-400">
                {appliance.replace(/_/g, " ")} · {slotLabel}
              </p>

              <div className={`mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium ${meta.text}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                <span>{meta.label}</span>
              </div>

              {inCall && (
                <div className="mt-1 font-mono text-xs tabular-nums text-slate-300">
                  {formatDuration(durationSec)}
                </div>
              )}

              {phoneState === "error" && errorText && (
                <p className="mt-1.5 max-w-[230px] truncate rounded bg-rose-950/60 px-2 py-0.5 text-[10px] text-rose-300">
                  {errorText}
                </p>
              )}

              {(phoneState === "speaking" || listening) && (
                <div className="mt-2">
                  <WaveformBars active={true} />
                </div>
              )}
            </div>
          </div>

          {/* Middle: Realistic 12-Key DTMF Dialer */}
          <div className="my-3">
            {showKeypad ? (
              <>
                <div className="mb-1.5 flex items-center justify-between px-1 text-[10px] text-slate-500">
                  <span>1 Confirm · 2 Cancel · 3 Reschedule</span>
                  {lastKey && (
                    <span className="font-mono text-blue-300">Key: {lastKey}</span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-x-4 gap-y-2.5 px-2">
                  {DIALER_KEYS.map(({ digit, sub, hint }) => {
                    const isPressed = pressedKey === digit;
                    const disabled = !inCall || phoneState === "processing";
                    return (
                      <button
                        key={digit}
                        type="button"
                        onClick={() => handleDigit(digit)}
                        disabled={disabled}
                        title={hint ? `${digit} — ${hint}` : `Press ${digit}`}
                        className={`flex h-[52px] flex-col items-center justify-center rounded-full border transition-all duration-100 ${
                          isPressed
                            ? "scale-95 border-blue-400 bg-blue-600/80 text-white"
                            : disabled
                            ? "border-white/5 bg-white/[0.04] text-slate-500 cursor-not-allowed"
                            : "border-white/10 bg-white/[0.09] text-white hover:bg-white/[0.17] active:scale-95"
                        }`}
                      >
                        <span className="text-[19px] font-medium leading-none">{digit}</span>
                        <span className="mt-0.5 text-[8.5px] font-medium tracking-[0.14em] text-slate-400">
                          {sub || (hint ? hint.toUpperCase() : "\u00A0")}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="flex h-[240px] flex-col items-center justify-center rounded-2xl border border-white/5 bg-white/[0.02] px-4 text-center">
                <WaveformBars active={phoneState === "speaking" || listening} />
                <p className="mt-3 text-xs text-slate-400">
                  Keypad hidden. Use controls below or type in the conversation panel.
                </p>
              </div>
            )}
          </div>

          {/* Bottom Controls */}
          <div className="space-y-3">
            {/* Utility Row */}
            <div className="grid grid-cols-4 gap-2 px-1">
              <ControlButton active={muted} onClick={onToggleMute} label={muted ? "Muted" : "Mute"}>
                {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </ControlButton>
              <ControlButton active={speakerOn} onClick={onToggleSpeaker} label="Speaker">
                {speakerOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </ControlButton>
              <ControlButton active={listening} onClick={onToggleMic} disabled={!inCall} label="Voice">
                <Mic className={`h-4 w-4 ${listening ? "text-rose-300" : ""}`} />
              </ControlButton>
              <ControlButton active={showKeypad} onClick={() => setShowKeypad((s) => !s)} label="Keypad">
                <Grid3X3 className="h-4 w-4" />
              </ControlButton>
            </div>

            {/* Primary Call / End / Incoming Actions */}
            {phoneState === "incoming" ? (
              <div className="flex items-center justify-center gap-6">
                <button
                  type="button"
                  onClick={onNoAnswer}
                  className="flex h-13 w-13 items-center justify-center rounded-full bg-rose-600 p-3.5 text-white shadow-lg hover:bg-rose-500 active:scale-95"
                  title="Decline / No answer"
                >
                  <PhoneOff className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={onAnswerIncoming}
                  className="flex h-13 w-13 items-center justify-center rounded-full bg-emerald-500 p-3.5 text-white shadow-lg hover:bg-emerald-400 active:scale-95"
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
                  disabled={phoneState === "processing"}
                  className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
                >
                  No Answer
                </button>
                <button
                  type="button"
                  onClick={onEndCall}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg hover:bg-rose-500 active:scale-95"
                  title="End simulated call"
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
                  title="Ring phone as simulated incoming call"
                >
                  Ring Test
                </button>
                <button
                  type="button"
                  onClick={onStartCall}
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg hover:bg-emerald-400 active:scale-95"
                  title="Start simulated call"
                >
                  <Phone className="h-5 w-5" />
                </button>
              </div>
            )}

            {/* Home indicator */}
            <div className="mx-auto mt-1 h-1 w-28 rounded-full bg-white/20" />
          </div>
        </div>
      </div>
    </div>
  );
}

function ControlButton({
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

function WaveformBars({ active, compact = false }: { active: boolean; compact?: boolean }) {
  const heights = compact ? [10, 14, 12, 16, 10] : [14, 24, 18, 28, 20, 12, 22];
  return (
    <div className="flex items-center justify-center gap-[3px]">
      {heights.map((h, i) => (
        <span
          key={i}
          style={{
            height: `${h}px`,
            animationDelay: `${i * 0.11}s`,
          }}
          className={`w-[2.5px] rounded-full ${
            active
              ? "voice-bar bg-sky-400"
              : "h-1 bg-slate-600"
          }`}
        />
      ))}
    </div>
  );
}
