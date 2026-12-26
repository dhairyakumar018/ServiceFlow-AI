import { useState } from "react";
import { Moon, RotateCcw, Shield, Sun, Volume2 } from "lucide-react";
import { api, getDemoSessionId, getOperatorHeader, setOperatorHeader, type HealthInfo } from "../api";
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
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function saveKeys() {
    setOperatorHeader("admin", adminKey);
    setOperatorHeader("live", liveKey);
    setMsg("Session keys saved locally in browser sessionStorage (cleared when tab closes).");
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
    <div className="mx-auto max-w-[900px] space-y-5 p-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">Workspace Settings</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Preferences apply only to your current browser session. Server secrets are never exposed to the frontend.
        </p>
      </div>

      {msg && (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
          {msg}
        </div>
      )}

      {/* Appearance & Voice */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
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

        <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
            <Volume2 className="h-4 w-4 text-blue-600" /> Voice &amp; Audio Simulator
          </div>
          <div className="space-y-2.5 text-xs">
            <ToggleRow
              label="Auto-speak agent replies (Browser SpeechSynthesis, EN/HI)"
              checked={voicePrefs.autoSpeak}
              onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, autoSpeak: v })}
            />
            <ToggleRow
              label="Play DTMF keypad tones & simulated ringback"
              checked={voicePrefs.dtmfEnabled}
              onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, dtmfEnabled: v })}
            />
            <ToggleRow
              label="Mute simulator audio"
              checked={voicePrefs.muted}
              onChange={(v) => onChangeVoicePrefs({ ...voicePrefs, muted: v })}
            />
          </div>
        </div>
      </div>

      {/* Session & Optional Operator Access Keys */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
          <Shield className="h-4 w-4 text-blue-600" /> Public Demo Access (Optional)
        </div>
        <div className="text-[11px] text-slate-500">
          Your isolated session ID: <code className="font-mono text-slate-700 dark:text-slate-300">{getDemoSessionId()}</code>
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
              X-Demo-Live-Key (unlocks live Gemini in public mode)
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
