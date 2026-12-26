// Strictly separated Business IVR State (backend-owned) and Audio Activity State (transport/mic-owned).

export type IvrWorkflowState =
  | "IDLE"
  | "RINGING"
  | "CONNECTING"
  | "LANGUAGE_SELECTION"
  | "APPOINTMENT_SELECTION"
  | "DETAIL_COLLECTION"
  | "DECISION"
  | "CLOSING"
  | "ENDED"
  | "ERROR";

export type AudioActivityState =
  | "IDLE"
  | "SPEAKING"
  | "LISTENING"
  | "CUSTOMER_SPEAKING"
  | "TRANSCRIBING"
  | "PROCESSING"
  | "MUTED"
  | "ON_HOLD"
  | "NO_ANSWER"
  | "ERROR";

export const IVR_STATE_LABELS: Record<IvrWorkflowState, string> = {
  IDLE: "Ready",
  RINGING: "Ringing…",
  CONNECTING: "Connecting…",
  LANGUAGE_SELECTION: "Language Selection",
  APPOINTMENT_SELECTION: "Appointment Menu",
  DETAIL_COLLECTION: "Collecting Details",
  DECISION: "Scheduling Decision",
  CLOSING: "Closing Call",
  ENDED: "Call Ended",
  ERROR: "Call Error",
};

export const AUDIO_STATE_LABELS: Record<AudioActivityState, string> = {
  IDLE: "Audio idle",
  SPEAKING: "AI speaking…",
  LISTENING: "Listening…",
  CUSTOMER_SPEAKING: "Speech detected",
  TRANSCRIBING: "Transcribing…",
  PROCESSING: "Processing…",
  MUTED: "Microphone muted",
  ON_HOLD: "Call on hold",
  NO_ANSWER: "No answer",
  ERROR: "Audio error",
};

export function isIvrInCall(ivr: IvrWorkflowState): boolean {
  return [
    "RINGING",
    "CONNECTING",
    "LANGUAGE_SELECTION",
    "APPOINTMENT_SELECTION",
    "DETAIL_COLLECTION",
    "DECISION",
    "CLOSING",
  ].includes(ivr);
}

export function canAcceptDtmfForIvr(ivr: IvrWorkflowState): boolean {
  return ["LANGUAGE_SELECTION", "APPOINTMENT_SELECTION", "DETAIL_COLLECTION"].includes(ivr);
}

export function canHoldForIvr(ivr: IvrWorkflowState): boolean {
  return ["LANGUAGE_SELECTION", "APPOINTMENT_SELECTION", "DETAIL_COLLECTION"].includes(ivr);
}

export function getKeypadContextHint(ivr: IvrWorkflowState): string {
  if (ivr === "LANGUAGE_SELECTION") return "1 — English · 2 — Hindi";
  if (ivr === "APPOINTMENT_SELECTION") return "1 — Confirm · 2 — Cancel · 3 — Reschedule";
  if (ivr === "DETAIL_COLLECTION") return "Listening to your response…";
  return "Simulated DTMF keypad";
}

export function normalizeBackendIvrState(raw?: string | null): IvrWorkflowState {
  switch ((raw || "").toUpperCase()) {
    case "LANGUAGE_SELECTION":
      return "LANGUAGE_SELECTION";
    case "APPOINTMENT_SELECTION":
      return "APPOINTMENT_SELECTION";
    case "DETAIL_COLLECTION":
      return "DETAIL_COLLECTION";
    case "DECISION":
      return "DECISION";
    case "CLOSING":
      return "CLOSING";
    case "ENDED":
      return "ENDED";
    case "ERROR":
      return "ERROR";
    default:
      return "LANGUAGE_SELECTION";
  }
}
