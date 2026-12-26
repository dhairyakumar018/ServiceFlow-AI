import { useEffect, useRef, useState } from "react";
import { Mic, Moon, Play, RotateCcw, Shield, Square, Sun, Volume2 } from "lucide-react";
import {
  api,
  getDemoSessionId,
  getOperatorHeader,
  setOperatorHeader,
  type HealthInfo,
  type VoiceProvidersInfo,
} from "../api";
import { AudioPlaybackManager, base64ToBlob } from "../lib/audioManager";
import { ContinuousVoiceListener, listAudioInputDevices, type MicDiagnostics } from "../lib/vadListener";
import type { VoicePrefs } from "./CallWorkspacePage";

interface Props {
  dark: boolean;
  onToggleDark: () => void;
  voicePrefs: VoicePrefs;
  onChangeVoicePrefs: (next: VoicePrefs) => void;
  health: HealthInfo | null;
  onDataChanged: () => void;
}

export function SettingsPage({
  dark,
  onToggleDark,
  voicePrefs,
  onChangeVoicePrefs,
  health,
  onDataChanged,
}: Props) {
  const [adminKey, setAdminKey] = useState(getOperatorHeader("admin"));
  const [liveKey, setLiveKey] = useState(getOperatorHeader("live"));
  const [providers, setProviders] = useState<VoiceProvidersInfo | null>(null);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [micTesting, setMicTesting] = useState(false);
  const [micTestLevel, setMicTestLevel] = useState(0);
  const [micTestPartial, setMicTestPartial] = useState("");
  const [micTestFinal, setMicTestFinal] = useState("");
  const [micTestDiag, setMicTestDiag] = useState<MicDiagnostics | null>(null);
  const micListenerRef = useRef<ContinuousVoiceListener | null>(null);
  const micTimerRef = useRef<number | null>(null);

  useEffect(() => {
    api.voiceProviders().then(setProviders).catch(() => {});
    listAudioInputDevices().then(setMics).catch(() => {});
    return () => {
      micListenerRef.current?.stop();
      if (micTimerRef.current) clearTimeout(micTimerRef.current);
    };
  }, []);

  function stopMicTest() {
    if (micTimerRef.current) {
      clearTimeout(micTimerRef.current);
      micTimerRef.current = null;
    }
    micListenerRef.current?.stop();
    micListenerRef.current = null;
    setMicTesting(false);
    setMicTestLevel(0);
  }

  async function toggleMicTest() {
    if (micTesting) {
      stopMicTest();
      return;
    }
    setMsg(null);
    setMicTestPartial("");
    setMicTestFinal("");
    const listener = new ContinuousVoiceListener();
    micListenerRef.current = listener;
    listener.setCallbacks({
      onLevel: (lvl) => setMicTestLevel(lvl),
      onDiagnostics: (d) => setMicTestDiag(d),
      onPartialTranscript: (t) => setMicTestPartial(t),
      onFinalTranscript: (t) => {
        setMicTestFinal(t);
        setMicTestPartial("");
      },
      onError: (err) => setMsg(`Mic test error: ${err}`),
    });
    setMicTesting(true);
    const ok = await listener.start(
      {
        deviceId: voicePrefs.micDeviceId || undefined,
        silenceMs: voicePrefs.silenceMs,
        energyThreshold: voicePrefs.energyThreshold,
        language: voicePrefs.language === "hi-IN" ? "hi-IN" : "en-IN",
      },
      false,
      false
    );
    if (!ok) {
      setMicTesting(false);
      return;
    }
    micTimerRef.current = window.setTimeout(() => stopMicTest(), 12000);
  }

  const selectedTtsMeta = providers?.tts.providers.find((p) => p.id === voicePrefs.ttsProvider);

  function saveKeys() {
    setOperatorHeader("admin", adminKey);
    setOperatorHeader("live", liveKey);
    setMsg("Session keys saved locally in browser sessionStorage (never sent to frontend logs or git).");
  }

  async function previewVoice() {
    setMsg(null);
    const mgr = new AudioPlaybackManager();
    mgr.unlock();
    mgr.setVolume(voicePrefs.volume);
    mgr.setSpeed(voicePrefs.speed);
    const sample =
      voicePrefs.language === "hi-IN"
        ? "नमस्ते, मैं ServiceFlow से बात कर रही हूँ। आपकी कल की अपॉइंटमेंट कन्फर्म करने के लिए कॉल किया है।"
        : "Hello, this is ServiceFlow calling to confirm your appliance repair appointment for tomorrow.";
    try {
      const res = await api.voiceTTS({
        text: sample,
        provider: voicePrefs.ttsProvider,
        language: voicePrefs.language,
        voice_id: voicePrefs.voiceId || undefined,
        speed: voicePrefs.speed,
      });
      const blob = res.audio_base64 && !res.fallback_to_browser ? base64ToBlob(res.audio_base64, res.mime_type) : null;
      if (res.fallback_to_browser) {
        mgr.setCallbacks({
          onVoiceResolved: (voiceName, voiceLang) => {
            setMsg(`Previewing via browser SpeechSynthesis: ${voiceName} (${voiceLang}).`);
          },
        });
      }
      mgr.enqueue({ id: `preview-${Date.now()}`, text: res.spoken_text || sample, language: voicePrefs.language, audioBytes: blob, isReplay: true });
      if (!res.fallback_to_browser) {
        setMsg(`Previewing via ${res.provider} (${res.model}, ${res.cached ? "cached" : `${res.latency_ms} ms`}).`);
      }
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Voice preview failed.");
    }
  }

  async function testConnection() {
    setMsg(null);
    try {
      const [h, vp] = await Promise.all([api.health(), api.voiceProviders()]);
      setProviders(vp);
      setMsg(
        `Connection OK — API: ${h.status}, Postgres: ${h.services.postgres.ok ? "OK" : "ERR"}, MongoDB: ${h.services.mongodb.ok ? "OK" : "ERR"}, TTS default: ${vp.tts.active_default}, STT default: ${vp.stt.active_default}.`
      );
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Connection test failed.");
    }
  }

  async function resetDemo() {
    setBusy(true);
    setMsg(null);
    try {
      await api.seedReset();
      onDataChanged();
      setMsg("Synthetic demo data reset to 10 visits, 3 technicians, 12 slots, and 4 waitlisted customers.");
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Reset failed (check X-Admin-Key in public demo mode).");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[960px] space-y-5 p-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
          Voice, Calling &amp; Workspace Settings
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Preferences are saved locally in your browser. All provider API keys stay strictly on the server.
        </p>
      </div>

      {msg && (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
          {msg}
        </div>
      )}

      {/* Voice & Calling Section */}
      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Volume2 className="h-4 w-4 text-blue-600" /> Voice &amp; Calling Providers
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={testConnection}
              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
            >
              Connection Test
            </button>
            <button
              onClick={toggleMicTest}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                micTesting
                  ? "bg-rose-600 text-white hover:bg-rose-700"
                  : "border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              }`}
            >
              {micTesting ? <Square className="h-3 w-3 fill-current" /> : <Mic className="h-3 w-3" />}
              {micTesting ? "Stop Mic Test" : "Test Microphone"}
            </button>
            <button
              onClick={previewVoice}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Play className="h-3 w-3" /> Test Voice
            </button>
          </div>
        </div>

        {(micTesting || micTestFinal || micTestDiag?.lastError) && (
          <div className="space-y-1.5 rounded-md border border-emerald-200 bg-emerald-50/70 p-3 text-xs dark:border-emerald-800/70 dark:bg-emerald-950/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                Microphone Self-Test (does not modify any appointment)
              </span>
              <span className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-300">
                perm: {micTestDiag?.permission || "—"} · track: {micTestDiag?.trackStatus || "—"} · stt:{" "}
                {micTestDiag?.recognitionActive ? "active" : "idle"} ({micTestDiag?.sttLanguage || "en-IN"})
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-emerald-200/70 dark:bg-emerald-900">
              <div
                className="h-full bg-emerald-600 transition-all duration-75"
                style={{ width: `${Math.round(micTestLevel * 100)}%` }}
              />
            </div>
            <div className="text-[11px] text-slate-700 dark:text-slate-200">
              <strong>Partial:</strong> {micTestPartial || "—"} &nbsp;·&nbsp; <strong>Final:</strong>{" "}
              {micTestFinal || "(speak a short sentence…)"}
            </div>
            {micTestDiag?.lastError && (
              <div className="text-[11px] text-rose-700 dark:text-rose-300">
                <strong>Error:</strong> {micTestDiag.lastError}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectField
            label="TTS Provider"
            value={voicePrefs.ttsProvider}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, ttsProvider: v, voiceId: "" })}
            options={[
              { value: "auto", label: `Auto (${providers?.tts.active_default || "browser"})` },
              ...(providers?.tts.providers.map((p) => ({
                value: p.id,
                label: `${p.id} ${p.configured ? "✓" : "(not set)"}`,
              })) || [{ value: "browser", label: "browser ✓" }]),
            ]}
          />
          <SelectField
            label="STT Provider"
            value={voicePrefs.sttProvider}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, sttProvider: v })}
            options={[
              { value: "auto", label: `Auto (${providers?.stt.active_default || "browser"})` },
              ...(providers?.stt.providers.map((p) => ({
                value: p.id,
                label: `${p.id} ${p.configured ? "✓" : "(not set)"}`,
              })) || [{ value: "browser", label: "browser ✓" }]),
            ]}
          />
          <SelectField
            label="Preferred Language"
            value={voicePrefs.language}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, language: v })}
            options={[
              { value: "auto", label: "Auto-detect (EN/HI)" },
              { value: "en-IN", label: "English (India)" },
              { value: "hi-IN", label: "Hindi (India)" },
            ]}
          />
          <SelectField
            label="Voice Selection"
            value={voicePrefs.voiceId}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, voiceId: v })}
            options={[
              { value: "", label: "Provider Default" },
              ...(selectedTtsMeta?.voices.map((v) => ({ value: v.id, label: v.label })) || []),
            ]}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 flex justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>Speaker Volume</span>
              <span>{Math.round(voicePrefs.volume * 100)}%</span>
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={voicePrefs.volume}
              onChange={(e) => onChangeVoicePrefs({ ...voicePrefs, volume: Number(e.target.value) })}
              className="w-full accent-blue-600"
            />
          </div>
          <div>
            <label className="mb-1 flex justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>Speaking Speed</span>
              <span>{voicePrefs.speed.toFixed(2)}x</span>
            </label>
            <input
              type="range"
              min="0.8"
              max="1.25"
              step="0.05"
              value={voicePrefs.speed}
              onChange={(e) => onChangeVoicePrefs({ ...voicePrefs, speed: Number(e.target.value) })}
              className="w-full accent-blue-600"
            />
          </div>
          <div>
            <label className="mb-1 flex justify-between text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>Silence Timeout (VAD)</span>
              <span>{voicePrefs.silenceMs} ms</span>
            </label>
            <input
              type="range"
              min="600"
              max="2400"
              step="100"
              value={voicePrefs.silenceMs}
              onChange={(e) => onChangeVoicePrefs({ ...voicePrefs, silenceMs: Number(e.target.value) })}
              className="w-full accent-blue-600"
            />
          </div>
        </div>

        {mics.length > 0 && (
          <SelectField
            label="Microphone Input Device"
            value={voicePrefs.micDeviceId}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, micDeviceId: v })}
            options={[
              { value: "", label: "System Default Microphone" },
              ...mics.map((m) => ({ value: m.deviceId, label: m.label || `Mic ${m.deviceId.slice(0, 6)}` })),
            ]}
          />
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
          <ToggleRow
            label="Automatic AI speech playback"
            checked={voicePrefs.autoSpeak}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, autoSpeak: v })}
          />
          <ToggleRow
            label="Continuous hands-free listening"
            checked={voicePrefs.continuousListening}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, continuousListening: v })}
          />
          <ToggleRow
            label="Allow interruption (barge-in, experimental)"
            checked={voicePrefs.allowBargeIn}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, allowBargeIn: v })}
          />
          <ToggleRow
            label="DTMF keypad tones"
            checked={voicePrefs.dtmfEnabled}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, dtmfEnabled: v })}
          />
          <ToggleRow
            label="Simulated ringing sound"
            checked={voicePrefs.ringEnabled}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, ringEnabled: v })}
          />
          <ToggleRow
            label="Mute simulator audio"
            checked={voicePrefs.muted}
            onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, muted: v })}
          />
        </div>
        <p className="text-[10.5px] text-slate-400">
          Turn-based mode is recommended by default to prevent speaker-to-mic self-transcription feedback loops.
          Browser SpeechSynthesis/SpeechRecognition serve as zero-cost fallbacks when no server TTS/STT key is set.
        </p>
      </div>

      {/* Appearance */}
      <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5">
          {dark ? <Moon className="h-4 w-4 text-blue-400" /> : <Sun className="h-4 w-4 text-amber-500" />}
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-white">Appearance Theme</div>
            <div className="text-[11px] text-slate-500">Switch between crisp light and dark navy workspaces.</div>
          </div>
        </div>
        <button
          onClick={onToggleDark}
          className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          {dark ? "Switch to Light" : "Switch to Dark"}
        </button>
      </div>

      {/* Public Demo Security */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
          <Shield className="h-4 w-4 text-blue-600" /> Public Demo Access (Optional)
        </div>
        <div className="text-[11px] text-slate-500">
          Session ID: <code className="font-mono text-slate-700 dark:text-slate-300">{getDemoSessionId()}</code>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
              X-Admin-Key (unlocks reset/test lab in public mode)
            </label>
            <input
              type="password"
              value={adminKey}
              onChange={(e) => setAdminKey(e.target.value)}
              placeholder="Optional"
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
              X-Demo-Live-Key (unlocks live LLM/TTS/STT in public mode)
            </label>
            <input
              type="password"
              value={liveKey}
              onChange={(e) => setLiveKey(e.target.value)}
              placeholder="Optional"
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={saveKeys}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            Save Session Keys
          </button>
          <button
            onClick={resetDemo}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
          >
            <RotateCcw className="h-3.5 w-3.5" /> {busy ? "Resetting…" : "Reset Synthetic Demo Seed"}
          </button>
        </div>
        <p className="text-[10.5px] text-slate-400">
          Backend runtime: {health?.llm_mode || "—"} ({health?.gemini_model || "—"}) · Public demo mode:{" "}
          {health?.public_demo_mode ? "ON" : "OFF"}
        </p>
      </div>
    </div>
  );
}

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between rounded bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
      <span className="text-slate-700 dark:text-slate-200">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded accent-blue-600"
      />
    </label>
  );
}
