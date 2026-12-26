// Real Web Audio API DTMF tones, simulated ringback, and browser SpeechSynthesis (zero paid voice services).
import { pickPreferredBrowserVoice } from "./audioManager";

const DTMF_FREQS: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "*": [941, 1209], "0": [941, 1336], "#": [941, 1477],
};

let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

export function playDtmfTone(key: string, enabled = true): void {
  if (!enabled) return;
  const pair = DTMF_FREQS[key];
  const ctx = getCtx();
  if (!pair || !ctx) return;

  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.06, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
  gain.connect(ctx.destination);

  pair.forEach((freq) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.14);
  });
}

export function playRingPulse(enabled = true): void {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.035, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
  gain.connect(ctx.destination);

  [440, 480].forEach((freq) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.45);
  });
}

export function supportsSpeechSynthesis(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function speakText(
  text: string,
  lang: string,
  opts?: { onStart?: () => void; onEnd?: () => void; muted?: boolean }
): boolean {
  if (opts?.muted || !supportsSpeechSynthesis()) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const hasDevanagari = /[\u0900-\u097F]/.test(text);
    const targetLang = hasDevanagari || lang === "hi" || lang === "hi-IN" ? "hi-IN" : "en-IN";
    const preferMale = !hasDevanagari && targetLang.startsWith("en");
    const preferred = pickPreferredBrowserVoice(window.speechSynthesis.getVoices(), targetLang, preferMale);
    if (preferred) {
      utter.voice = preferred;
      utter.lang = preferred.lang;
    } else {
      utter.lang = targetLang;
    }
    utter.rate = 1.0;
    utter.onstart = () => opts?.onStart?.();
    utter.onend = () => opts?.onEnd?.();
    utter.onerror = () => opts?.onEnd?.();
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  if (supportsSpeechSynthesis()) {
    window.speechSynthesis.cancel();
  }
}

export function detectDisplayLanguage(text: string): "HI" | "HI-EN" | "EN" {
  if (/[\u0900-\u097F]/.test(text)) return "HI";
  if (/\b(?:ghar|paas|hai|nahi|karo|kal|dopahar|shaam|kitna|kharcha|baad|mat|baje)\b/i.test(text)) {
    return "HI-EN";
  }
  return "EN";
}
