// Root-cause fixed continuous Microphone + RMS VAD + Browser SpeechRecognition manager.
// Fixes:
//  1. Honors setPaused(true) even when called while getUserMedia() is still pending.
//  2. Prevents duplicate/stale SpeechRecognition instances via startGeneration & explicit handler detach.
//  3. Safely retries InvalidStateError / unexpected onend with bounded backoff instead of silently dying.
//  4. Surfaces real mic permission, track status, recognition errors, and dynamic EN/HI language switching.
//  5. Deduplicates rapid identical final transcripts from Chrome.

export interface VADConfig {
  deviceId?: string;
  silenceMs: number;
  energyThreshold: number;
  minSpeechMs: number;
  language: string; // "auto" | "en-IN" | "hi-IN"
}

export interface MicDiagnostics {
  permission: "unknown" | "granted" | "denied";
  trackStatus: "inactive" | "live" | "ended";
  deviceLabel: string;
  recognitionActive: boolean;
  sttLanguage: string;
  lastError: string | null;
}

export interface VADCallbacks {
  onLevel?: (rms: number) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: (audioBlob: Blob | null) => void;
  onPartialTranscript?: (text: string) => void;
  onFinalTranscript?: (text: string) => void;
  onDiagnostics?: (diag: MicDiagnostics) => void;
  onError?: (msg: string) => void;
}

type SpeechRecLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((e: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export class ContinuousVoiceListener {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private recognition: SpeechRecLike | null = null;
  private restartTimer: number | null = null;
  private running = false;
  private desiredPaused = false;
  private startGeneration = 0;
  private speaking = false;
  private speechStartedAt = 0;
  private lastVoiceAt = 0;
  private lastFinalText = "";
  private lastFinalAt = 0;
  private recognitionActive = false;
  private permission: "unknown" | "granted" | "denied" = "unknown";
  private trackStatus: "inactive" | "live" | "ended" = "inactive";
  private deviceLabel = "Default";
  private lastError: string | null = null;
  private cb: VADCallbacks = {};
  private cfg: VADConfig = {
    silenceMs: 1100,
    energyThreshold: 0.035,
    minSpeechMs: 250,
    language: "en-IN",
  };
  private useServerSTT = false;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  setCallbacks(cb: VADCallbacks) {
    this.cb = cb;
  }

  getDiagnostics(): MicDiagnostics {
    return {
      permission: this.permission,
      trackStatus: this.trackStatus,
      deviceLabel: this.deviceLabel,
      recognitionActive: this.recognitionActive,
      sttLanguage: this.effectiveLang(),
      lastError: this.lastError,
    };
  }

  private emitDiag() {
    this.cb.onDiagnostics?.(this.getDiagnostics());
  }

  private effectiveLang(): string {
    if (this.cfg.language === "hi" || this.cfg.language === "hi-IN") return "hi-IN";
    return "en-IN";
  }

  async start(cfg: Partial<VADConfig>, useServerSTT: boolean, startPaused = false): Promise<boolean> {
    this.stop();
    const myGen = ++this.startGeneration;
    this.cfg = { ...this.cfg, ...cfg };
    this.useServerSTT = useServerSTT;
    this.desiredPaused = startPaused;
    this.lastError = null;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.permission = "denied";
      this.lastError = "Microphone API unavailable in this browser.";
      this.emitDiag();
      this.cb.onError?.(this.lastError);
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: this.cfg.deviceId ? { exact: this.cfg.deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      // If stop() was called while awaiting permission, release immediately
      if (myGen !== this.startGeneration) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.stream = stream;
      this.permission = "granted";
      const track = stream.getAudioTracks()[0];
      if (track) {
        this.trackStatus = track.readyState === "live" ? "live" : "ended";
        this.deviceLabel = track.label || "Default Microphone";
        track.onended = () => {
          this.trackStatus = "ended";
          this.emitDiag();
        };
      }
    } catch (err) {
      if (myGen !== this.startGeneration) return false;
      this.permission = "denied";
      this.trackStatus = "inactive";
      this.lastError =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission denied — enable it in browser address bar or use keypad/text."
          : "Could not access microphone device.";
      this.emitDiag();
      this.cb.onError?.(this.lastError);
      return false;
    }

    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor && this.stream) {
        this.audioCtx = new Ctor();
        if (this.audioCtx.state === "suspended") {
          await this.audioCtx.resume().catch(() => {});
        }
        const source = this.audioCtx.createMediaStreamSource(this.stream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 512;
        source.connect(this.analyser);
      }
    } catch {
      /* analyser is optional */
    }

    this.running = true;
    this.emitDiag();
    this.tickEnergy();

    // CRITICAL FIX: honor desiredPaused set while getUserMedia was resolving!
    if (!this.desiredPaused && !this.useServerSTT) {
      this.startBrowserRecognition(myGen);
    }
    return true;
  }

  /** Switch STT language cleanly after LANGUAGE_SELECTION without losing mic stream. */
  setLanguage(lang: string): void {
    const next = lang === "hi" || lang === "hi-IN" ? "hi-IN" : "en-IN";
    if (this.cfg.language === next) return;
    this.cfg.language = next;
    this.emitDiag();
    if (this.running && !this.desiredPaused && !this.useServerSTT) {
      this.teardownRecognition();
      this.scheduleRecognitionRestart(220);
    }
  }

  /** Pause/resume recognition cleanly (turn-based echo prevention). */
  setPaused(paused: boolean): void {
    this.desiredPaused = paused;
    if (paused) {
      this.speaking = false;
      this.clearRestartTimer();
      this.stopRecorder(false);
      this.teardownRecognition();
      this.cb.onLevel?.(0);
      this.emitDiag();
    } else if (this.running && !this.useServerSTT) {
      if (this.audioCtx?.state === "suspended") {
        this.audioCtx.resume().catch(() => {});
      }
      if (!this.recognitionActive && !this.recognition) {
        this.scheduleRecognitionRestart(150);
      }
    }
  }

  stop(): void {
    this.startGeneration += 1;
    this.running = false;
    this.desiredPaused = false;
    this.speaking = false;
    this.clearRestartTimer();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.stopRecorder(false);
    this.teardownRecognition();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.trackStatus = "inactive";
    this.cb.onLevel?.(0);
    this.emitDiag();
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private scheduleRecognitionRestart(delayMs: number): void {
    this.clearRestartTimer();
    const myGen = this.startGeneration;
    this.restartTimer = window.setTimeout(() => {
      this.restartTimer = null;
      if (this.running && !this.desiredPaused && !this.useServerSTT && myGen === this.startGeneration) {
        this.startBrowserRecognition(myGen);
      }
    }, delayMs);
  }

  private teardownRecognition(): void {
    const rec = this.recognition;
    this.recognition = null;
    this.recognitionActive = false;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    }
  }

  private startBrowserRecognition(myGen: number): void {
    if (this.recognition || this.desiredPaused || !this.running || myGen !== this.startGeneration) return;
    const SR =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecLike }).webkitSpeechRecognition;
    if (!SR) {
      this.lastError = "SpeechRecognition not supported in this browser (use Chrome/Edge or text/keypad).";
      this.emitDiag();
      this.cb.onError?.(this.lastError);
      return;
    }

    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = this.effectiveLang();

      rec.onstart = () => {
        if (myGen !== this.startGeneration) return;
        this.recognitionActive = true;
        this.lastError = null;
        this.emitDiag();
      };

      rec.onresult = (e) => {
        if (this.desiredPaused || myGen !== this.startGeneration) return;
        let interim = "";
        let finalText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += t;
          else interim += t;
        }
        if (interim.trim()) this.cb.onPartialTranscript?.(interim.trim());
        if (finalText.trim()) {
          const cleaned = finalText.trim();
          const now = Date.now();
          // Dedupe Chrome duplicate final events
          if (cleaned === this.lastFinalText && now - this.lastFinalAt < 1500) return;
          this.lastFinalText = cleaned;
          this.lastFinalAt = now;
          this.cb.onFinalTranscript?.(cleaned);
        }
      };

      rec.onerror = (e) => {
        if (myGen !== this.startGeneration) return;
        const code = e.error || "unknown";
        if (code === "no-speech" || code === "aborted") {
          return; // Normal silence/pause events
        }
        const map: Record<string, string> = {
          "not-allowed": "Microphone permission denied by browser.",
          "service-not-allowed": "Speech recognition service blocked by browser settings.",
          "audio-capture": "No working microphone detected.",
          network: "Browser speech recognition network error.",
          "language-not-supported": `Speech recognition language '${rec.lang}' not supported.`,
        };
        this.lastError = map[code] || `Speech recognition error: ${code}`;
        this.emitDiag();
        if (code === "not-allowed" || code === "audio-capture" || code === "service-not-allowed") {
          this.cb.onError?.(this.lastError);
          this.desiredPaused = true;
        }
      };

      rec.onend = () => {
        if (this.recognition === rec) {
          this.recognition = null;
          this.recognitionActive = false;
          this.emitDiag();
        }
        if (this.running && !this.desiredPaused && !this.useServerSTT && myGen === this.startGeneration) {
          this.scheduleRecognitionRestart(260);
        }
      };

      this.recognition = rec;
      rec.start();
    } catch (err) {
      this.recognition = null;
      this.recognitionActive = false;
      this.lastError = `Recognition restart scheduled (${err instanceof Error ? err.name : "busy"}).`;
      this.emitDiag();
      if (this.running && !this.desiredPaused) {
        this.scheduleRecognitionRestart(400);
      }
    }
  }

  private tickEnergy = () => {
    if (!this.running) return;
    if (this.analyser) {
      const buf = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      this.cb.onLevel?.(this.desiredPaused ? 0 : Math.min(1, rms * 3.8));

      if (!this.desiredPaused) {
        const now = performance.now();
        if (rms >= this.cfg.energyThreshold) {
          this.lastVoiceAt = now;
          if (!this.speaking) {
            this.speaking = true;
            this.speechStartedAt = now;
            this.cb.onSpeechStart?.();
            if (this.useServerSTT) this.startRecorder();
          }
        } else if (this.speaking && now - this.lastVoiceAt >= this.cfg.silenceMs) {
          const dur = this.lastVoiceAt - this.speechStartedAt;
          this.speaking = false;
          if (dur >= this.cfg.minSpeechMs) {
            if (this.useServerSTT) this.stopRecorder(true);
            else this.cb.onSpeechEnd?.(null);
          } else if (this.useServerSTT) {
            this.stopRecorder(false);
          }
        }
      }
    }
    this.rafId = requestAnimationFrame(this.tickEnergy);
  };

  private startRecorder(): void {
    if (!this.stream || typeof MediaRecorder === "undefined") return;
    try {
      this.chunks = [];
      const rec = new MediaRecorder(this.stream, { mimeType: "audio/webm" });
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) this.chunks.push(e.data);
      };
      this.recorder = rec;
      rec.start();
    } catch {
      /* ignore */
    }
  }

  private stopRecorder(emit: boolean): void {
    const rec = this.recorder;
    this.recorder = null;
    if (!rec || rec.state === "inactive") return;
    if (emit) {
      rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: "audio/webm" });
        this.chunks = [];
        this.cb.onSpeechEnd?.(blob.size > 500 ? blob : null);
      };
    } else {
      rec.onstop = () => {
        this.chunks = [];
      };
    }
    try {
      rec.stop();
    } catch {
      /* ignore */
    }
  }
}

export async function listAudioInputDevices(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "audioinput");
  } catch {
    return [];
  }
}
