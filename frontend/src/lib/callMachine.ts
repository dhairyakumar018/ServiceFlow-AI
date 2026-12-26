export type CallLifecycleState =
  | "idle"
  | "incoming"
  | "ringing"
  | "connecting"
  | "connected"
  | "ai_speaking"
  | "listening"
  | "customer_speaking"
  | "processing"
  | "on_hold"
  | "muted"
  | "ending"
  | "ended"
  | "no_answer"
  | "error";

export interface CallStateMeta {
  label: string;
  shortLabel: string;
  tone: "neutral" | "active" | "processing" | "speaking" | "warn" | "error";
  inCall: boolean;
}

export const CALL_STATE_META: Record<CallLifecycleState, CallStateMeta> = {
  idle: { label: "Ready to simulate call", shortLabel: "Ready", tone: "neutral", inCall: false },
  incoming: { label: "Incoming simulated call", shortLabel: "Incoming", tone: "active", inCall: false },
  ringing: { label: "Ringing virtual line…", shortLabel: "Ringing", tone: "warn", inCall: true },
  connecting: { label: "Connecting to agent…", shortLabel: "Connecting", tone: "warn", inCall: true },
  connected: { label: "Connected (simulated call)", shortLabel: "Connected", tone: "active", inCall: true },
  ai_speaking: { label: "AI speaking…", shortLabel: "AI Speaking", tone: "speaking", inCall: true },
  listening: { label: "Listening for customer…", shortLabel: "Listening", tone: "active", inCall: true },
  customer_speaking: { label: "Customer speaking…", shortLabel: "Speaking", tone: "active", inCall: true },
  processing: { label: "Agent processing…", shortLabel: "Processing", tone: "processing", inCall: true },
  on_hold: { label: "Call on hold", shortLabel: "On Hold", tone: "warn", inCall: true },
  muted: { label: "Microphone muted", shortLabel: "Muted", tone: "warn", inCall: true },
  ending: { label: "Ending call…", shortLabel: "Ending", tone: "neutral", inCall: true },
  ended: { label: "Call ended", shortLabel: "Ended", tone: "neutral", inCall: false },
  no_answer: { label: "No answer recorded", shortLabel: "No Answer", tone: "warn", inCall: false },
  error: { label: "Connection error", shortLabel: "Error", tone: "error", inCall: false },
};

export function isCallActive(state: CallLifecycleState): boolean {
  return CALL_STATE_META[state].inCall;
}

export function canAcceptDtmf(state: CallLifecycleState): boolean {
  return ["connected", "ai_speaking", "listening", "customer_speaking", "muted"].includes(state);
}

export function canToggleHold(state: CallLifecycleState): boolean {
  return ["connected", "ai_speaking", "listening", "customer_speaking", "muted", "on_hold"].includes(state);
}
