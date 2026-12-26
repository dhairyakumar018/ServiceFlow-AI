// Continuous hands-free Microphone + RMS Voice Activity Detection (with Echo Cancellation & safe turn-based fallback).

export interface VADConfig {
  deviceId?: string;
  silenceMs: number;          // e.g. 1100ms silence ends utterance
  energyThreshold: number;    // e.g. 0.035 RMS level
  minSpeechMs: number;        // e.g. 300ms rejects short clicks
  language: string;
}

export interface VADCallbacks {
  onLevel?: (rms: number) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: (audioBlob: Blob | null) => void;
  onPartialTranscript?: (text: string) => void;
  onFinalTranscript?: (text: string) => void;
  onError?: (msg: string) => void;
}

type SpeechRecLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (e: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void;
  onerror: (e: { error?: string }) => void;
  onend: () => void;
  start: () => void;
  stop: () => void;
};

export class ContinuousVoiceListener {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private recognition: SpeechRecLike | null = null;
  private running = false;
  private paused = false;
  private speaking = false;
  private speechStartedAt = 0;
  private lastVoiceAt = 0;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private cb: VADCallbacks = {};
  private cfg: VADConfig = {
    silenceMs: 1100,
    energyThreshold: 0.04,
    minSpeechMs: 300,
    language: "auto",
  };
  private useServerSTT = false;

  setCallbacks(cb: VADCallbacks) {
    this.cb = cb;
  }

  async start(cfg: Partial<VADConfig>, useServerSTT: boolean): Promise<boolean> {
    this.stop();
    this.cfg = { ...this.cfg, ...cfg };
    this.useServerSTT = useServerSTT;
    this.paused = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.cb.onError?.("Microphone API not available in this browser.");
      return false;
    }

    try {
      const constraints: MediaStreamConstraints = {
        audio: {
          deviceId: this.cfg.deviceId ? { exact: this.cfg.deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      };
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch {
      this.cb.onError?.("Microphone permission denied — you can continue typing or using the keypad.");
      return false;
    }

    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        this.audioCtx = new Ctor();
        const source = this.audioCtx.createMediaStreamSource(this.stream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 512;
        source.connect(this.analyser);
      }
    } catch {
      /* analyser optional */
    }

    this.running = true;
    this.tickEnergy();

    if (!this.useServerSTT) {
      this.startBrowserRecognition();
    }
    return true;
  }

  /** Pause recognition cleanly while AI is speaking (turn-based echo prevention). */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.speaking = false;
      this.stopRecorder(false);
      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch {
          /* ignore */
        }
      }
    } else if (this.running && !this.useServerSTT) {
      this.startBrowserRecognition();
    }
  }

  stop(): void {
    this.running = false;
    this.paused = false;
    this.speaking = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.stopRecorder(false);
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        /* ignore */
      }
      this.recognition = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.cb.onLevel?.(0);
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
      this.cb.onLevel?.(this.paused ? 0 : Math.min(1, rms * 3.5));

      if (!this.paused) {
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

  private startBrowserRecognition(): void {
    const SR =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecLike }).webkitSpeechRecognition;
    if (!SR) {
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = this.cfg.language === "hi-IN" ? "hi-IN" : "en-IN";

      rec.onresult = (e) => {
        if (this.paused) return;
        let interim = "";
        let finalText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finalText += t;
          else interim += t;
        }
        if (interim.trim()) this.cb.onPartialTranscript?.(interim.trim());
        if (finalText.trim()) this.cb.onFinalTranscript?.(finalText.trim());
      };

      rec.onerror = (e) => {
        if (e.error === "not-allowed") {
          this.cb.onError?.("Microphone permission denied.");
        }
      };

      rec.onend = () => {
        if (this.running && !this.paused && !this.useServerSTT) {
          setTimeout(() => {
            if (this.running && !this.paused) {
              try {
                rec.start();
              } catch {
                /* ignore */
              }
            }
          }, 180);
        }
      };
      this.recognition = rec;
      rec.start();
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
