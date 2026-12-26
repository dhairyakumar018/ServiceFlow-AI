// Centralized sequential Audio Playback Manager with dedupe, unlock, neural audio & browser TTS fallback.

export interface AudioQueueItem {
  id: string;
  text: string;
  language: string;
  audioBytes?: Blob | null;
  isReplay?: boolean;
}

export interface AudioManagerCallbacks {
  onStart?: (id: string) => void;
  onProgress?: (progress: number) => void;
  onComplete?: (id: string) => void;
  onQueueEmpty?: () => void;
  onVoiceResolved?: (voiceName: string, lang: string) => void;
  onError?: (err: string) => void;
}

const MALE_VOICE_RE =
  /\b(male|prabhat|ravi|rishi|arjun|madhur|david|mark|george|guy|ryan|andrew|brian|william|daniel|alex|oliver|james|thomas|eric|christopher|roger|steffan|matthew|joey|justin|kevin|russell|arthur|gordon|lee|fred)\b/i;
const FEMALE_VOICE_RE =
  /\b(female|neerja|heera|zira|samantha|victoria|karen|tessa|moira|aria|jenny|michelle|ana|ava|emma|sonia|libby|hazel|susan|kalpana|swara|lekha|priya|anushka|veena|aditi|raveena|kajal|kavya|eva)\b/i;
const NATURAL_VOICE_RE = /natural|neural|online|google/i;

export function pickPreferredBrowserVoice(
  voices: SpeechSynthesisVoice[],
  targetLang: string,
  preferMale: boolean
): SpeechSynthesisVoice | undefined {
  if (!voices.length) return undefined;
  const langPrefix = targetLang.slice(0, 2).toLowerCase();
  const isExact = (v: SpeechSynthesisVoice) => v.lang.toLowerCase() === targetLang.toLowerCase();
  const isPrefix = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().startsWith(langPrefix);

  if (preferMale) {
    const isMale = (v: SpeechSynthesisVoice) =>
      MALE_VOICE_RE.test(v.name) && !FEMALE_VOICE_RE.test(v.name);
    const isNotFemale = (v: SpeechSynthesisVoice) => !FEMALE_VOICE_RE.test(v.name);

    return (
      voices.find((v) => isExact(v) && isMale(v) && NATURAL_VOICE_RE.test(v.name)) ||
      voices.find((v) => isExact(v) && isMale(v)) ||
      voices.find((v) => isPrefix(v) && isMale(v) && NATURAL_VOICE_RE.test(v.name)) ||
      voices.find((v) => isPrefix(v) && isMale(v)) ||
      voices.find((v) => isExact(v) && isNotFemale(v)) ||
      voices.find((v) => isPrefix(v) && isNotFemale(v)) ||
      voices.find((v) => isExact(v)) ||
      voices.find((v) => isPrefix(v))
    );
  }

  return (
    voices.find((v) => isExact(v) && NATURAL_VOICE_RE.test(v.name)) ||
    voices.find((v) => isExact(v)) ||
    voices.find((v) => isPrefix(v) && NATURAL_VOICE_RE.test(v.name)) ||
    voices.find((v) => isPrefix(v))
  );
}

function ensureVoicesLoaded(timeoutMs = 500): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return Promise.resolve([]);
  }
  const existing = window.speechSynthesis.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.speechSynthesis.removeEventListener("voiceschanged", onChange);
      resolve(window.speechSynthesis.getVoices());
    };
    const onChange = () => done();
    const timer = window.setTimeout(done, timeoutMs);
    window.speechSynthesis.addEventListener("voiceschanged", onChange);
  });
}

export class AudioPlaybackManager {
  private queue: AudioQueueItem[] = [];
  private playedIds = new Set<string>();
  private playing = false;
  private paused = false;
  private currentEl: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private currentId: string | null = null;
  private unlocked = false;
  private volume = 1.0;
  private muted = false;
  private speakerOn = true;
  private speed = 1.0;
  private callbacks: AudioManagerCallbacks = {};

  setCallbacks(cb: AudioManagerCallbacks) {
    this.callbacks = cb;
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.currentEl) this.currentEl.volume = this.effectiveVolume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.currentEl) this.currentEl.volume = this.effectiveVolume();
    if (m && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  setSpeakerOn(on: boolean) {
    this.speakerOn = on;
    if (this.currentEl) this.currentEl.volume = this.effectiveVolume();
  }

  setSpeed(rate: number) {
    this.speed = Math.max(0.7, Math.min(1.3, rate));
    if (this.currentEl) this.currentEl.playbackRate = this.speed;
  }

  private effectiveVolume(): number {
    return this.muted || !this.speakerOn ? 0 : this.volume;
  }

  /** Unlock browser autoplay inside a direct user click gesture (Start Call / Answer). */
  unlock(): void {
    if (this.unlocked || typeof window === "undefined") return;
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        const ctx = new Ctor();
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
        ctx.resume().catch(() => {});
      }
      this.unlocked = true;
    } catch {
      /* ignore */
    }
  }

  enqueue(item: AudioQueueItem): boolean {
    if (!item.isReplay && this.playedIds.has(item.id)) {
      return false; // Duplicate playback prevented
    }
    this.playedIds.add(item.id);
    this.queue.push(item);
    if (!this.playing) {
      void this.drain();
    }
    return true;
  }

  markHistoricalAsPlayed(ids: string[]): void {
    for (const id of ids) this.playedIds.add(id);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getCurrentId(): string | null {
    return this.currentId;
  }

  togglePause(): boolean {
    if (!this.playing) return false;
    this.paused = !this.paused;
    if (this.currentEl) {
      if (this.paused) this.currentEl.pause();
      else this.currentEl.play().catch(() => {});
    } else if (typeof window !== "undefined" && "speechSynthesis" in window) {
      if (this.paused) window.speechSynthesis.pause();
      else window.speechSynthesis.resume();
    }
    return this.paused;
  }

  stopAll(): void {
    this.queue = [];
    this.playing = false;
    this.paused = false;
    if (this.currentEl) {
      this.currentEl.pause();
      this.currentEl.src = "";
      this.currentEl = null;
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.currentId = null;
    this.callbacks.onProgress?.(0);
  }

  private async drain(): Promise<void> {
    if (this.playing) return;
    this.playing = true;
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.currentId = item.id;
      this.callbacks.onStart?.(item.id);
      this.callbacks.onProgress?.(0);

      if (this.muted || !this.speakerOn) {
        this.callbacks.onComplete?.(item.id);
        continue;
      }

      if (item.audioBytes && item.audioBytes.size > 0) {
        await this.playBlob(item.audioBytes);
      } else {
        await this.playBrowserSpeech(item.text, item.language);
      }
      this.callbacks.onProgress?.(1);
      this.callbacks.onComplete?.(item.id);
    }
    this.currentId = null;
    this.playing = false;
    this.callbacks.onQueueEmpty?.();
  }

  private playBlob(blob: Blob): Promise<void> {
    return new Promise((resolve) => {
      try {
        const url = URL.createObjectURL(blob);
        this.currentUrl = url;
        const audio = new Audio(url);
        audio.volume = this.effectiveVolume();
        audio.playbackRate = this.speed;
        this.currentEl = audio;

        const cleanup = () => {
          if (this.currentUrl === url) {
            URL.revokeObjectURL(url);
            this.currentUrl = null;
          }
          if (this.currentEl === audio) this.currentEl = null;
          resolve();
        };

        audio.ontimeupdate = () => {
          if (audio.duration > 0) {
            this.callbacks.onProgress?.(audio.currentTime / audio.duration);
          }
        };
        audio.onended = cleanup;
        audio.onerror = () => {
          this.callbacks.onError?.("Audio playback failed; using text fallback.");
          cleanup();
        };
        audio.play().catch(() => {
          this.callbacks.onError?.("Browser blocked autoplay — click Play to hear this message.");
          cleanup();
        });
      } catch {
        resolve();
      }
    });
  }

  private async playBrowserSpeech(text: string, language: string): Promise<void> {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    const voices = await ensureVoicesLoaded(500);
    return new Promise((resolve) => {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        const hasDevanagari = /[\u0900-\u097F]/.test(text);
        const targetLang = hasDevanagari || language === "hi" || language === "hi-IN" ? "hi-IN" : "en-IN";
        // Switch English responses to a male voice (bilingual/Hindi opening remains the original female voice)
        const preferMale = !hasDevanagari && targetLang.startsWith("en");
        const preferred = pickPreferredBrowserVoice(voices, targetLang, preferMale);

        if (preferred) {
          utter.voice = preferred;
          // Match utter.lang to the selected voice's locale so Chrome/Edge honors en-GB/en-US male voices
          utter.lang = preferred.lang;
          const isExplicitMale = MALE_VOICE_RE.test(preferred.name) && !FEMALE_VOICE_RE.test(preferred.name);
          utter.pitch = preferMale && !isExplicitMale ? 0.85 : 1.0;
          this.callbacks.onVoiceResolved?.(preferred.name, preferred.lang);
        } else {
          utter.lang = targetLang;
          utter.pitch = preferMale ? 0.85 : 1.0;
          this.callbacks.onVoiceResolved?.("system-default", targetLang);
        }
        utter.rate = this.speed;
        utter.volume = this.effectiveVolume();

        const safetyTimer = setTimeout(() => resolve(), Math.max(4000, text.length * 110));
        utter.onend = () => {
          clearTimeout(safetyTimer);
          resolve();
        };
        utter.onerror = () => {
          clearTimeout(safetyTimer);
          resolve();
        };
        window.speechSynthesis.speak(utter);
      } catch {
        resolve();
      }
    });
  }
}

export function base64ToBlob(b64: string, mimeType: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || "audio/mpeg" });
}
