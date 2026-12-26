const BASE = import.meta.env.VITE_API_BASE_URL || "/api";

export function getDemoSessionId(): string {
  try {
    const key = "serviceflow_demo_session";
    let id = window.sessionStorage.getItem(key);
    if (!id) {
      id = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      window.sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "anonymous";
  }
}

export function getOperatorHeader(name: "admin" | "live"): string {
  try {
    return window.sessionStorage.getItem(`serviceflow_key_${name}`) || "";
  } catch {
    return "";
  }
}

export function setOperatorHeader(name: "admin" | "live", value: string): void {
  try {
    if (value.trim()) window.sessionStorage.setItem(`serviceflow_key_${name}`, value.trim());
    else window.sessionStorage.removeItem(`serviceflow_key_${name}`);
  } catch {
    /* ignore */
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const extra: Record<string, string> = {};
  const adminKey = getOperatorHeader("admin");
  const liveKey = getOperatorHeader("live");
  if (adminKey) extra["X-Admin-Key"] = adminKey;
  if (liveKey) extra["X-Demo-Live-Key"] = liveKey;

  const res = await fetch(`${BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      "X-Demo-Session": getDemoSessionId(),
      ...extra,
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) msg = body.detail;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json();
}

export interface HealthInfo {
  status: string;
  simulation_mode: boolean;
  public_demo_mode?: boolean;
  llm_mode: string;
  gemini_model: string;
  langsmith_enabled: boolean;
  visit_date: string;
  timezone: string;
  services: {
    postgres: { ok: boolean; detail: string };
    mongodb: { ok: boolean; detail: string };
    chromadb: { ok: boolean; faq_entries: number; embedding_mode: string };
  };
}

export interface OverviewData {
  visit_date: string;
  total_visits: number;
  by_status: Record<string, number>;
  technicians: number;
  open_slots: number;
  waitlist_active: number;
  open_handoffs: number;
  opted_out_customers: number;
  pending_outbox_events: number;
  llm_mode: string;
}

export interface VisitItem {
  id: number;
  customer_id: number;
  customer_name: string;
  language: string;
  do_not_call: boolean;
  appliance: string;
  problem_summary: string | null;
  landmark: string | null;
  visit_date: string;
  status: string;
  retry_count: number;
  slot: {
    slot_id: number;
    technician: string;
    start_time: string;
    end_time: string;
    schedule_status: string;
    reason: string;
  } | null;
}

export interface RunSummary {
  run_id: string;
  thread_id: string;
  visit_id: number;
  customer_id: number;
  status: string;
  current_node: string;
  trace_id: string | null;
  trace_url: string | null;
  updated_at: string;
}

export interface RunState {
  run_id: string;
  thread_id: string;
  visit_id: number;
  customer_id: number;
  customer_name: string;
  status: string;
  current_node: string;
  ivr_state?: string;
  selected_language?: string | null;
  next_prompt: string;
  retry_count: number;
  clarification_count: number;
  extracted_details: Record<string, unknown> | null;
  retrieved_documents: Array<{ source_id: string; content: string; score: number }>;
  decision: Record<string, unknown> | null;
  alternatives: Array<{
    slot_id: number;
    technician_id: number;
    technician_name: string;
    visit_date: string;
    start_time: string;
    end_time: string;
  }>;
  waitlist_offer: Record<string, unknown> | null;
  human_handoff: boolean;
  handoff_reason: string | null;
  do_not_call: boolean;
  messages: Array<{ role: string; node: string; content: string; meta?: Record<string, unknown> }>;
  errors: string[];
  duplicate_event: boolean;
  llm_mode: string;
  trace_id: string | null;
  trace_url: string | null;
}

export interface RunLogs {
  run_id: string;
  postgres_call_responses: Array<{
    event_id: string;
    attempt: number;
    input_type: string;
    response: string;
    outcome: string;
    created_at: string;
  }>;
  mongodb_available: boolean;
  mongodb_error: string | null;
  mongodb_logs: Record<string, Array<Record<string, unknown>>>;
}

export interface SlotGridItem {
  slot_id: number;
  technician_id: number;
  technician: string;
  skills: string[];
  visit_date: string;
  start_time: string;
  end_time: string;
  occupied: boolean;
  booking: {
    schedule_id: number;
    visit_id: number;
    customer: string;
    appliance: string;
    problem: string | null;
    landmark: string | null;
    status: string;
    reason: string;
    do_not_call: boolean;
  } | null;
}

export interface WaitlistItem {
  id: number;
  customer_id: number;
  customer_name: string;
  appliance: string;
  priority: number;
  preferred_slot: string | null;
  offered_slot_id: number | null;
  status: string;
  created_at: string;
}

export interface HandoffItem {
  id: number;
  visit_id: number;
  customer_name: string | null;
  appliance: string | null;
  run_id: string | null;
  reason: string;
  priority: string;
  status: string;
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface ValidationScenarioSpec {
  case_id: number;
  title: string;
  input_summary: string;
  expected: string;
}

export interface CaseResult extends ValidationScenarioSpec {
  passed: boolean;
  observed_status: string;
  observed_node: string;
  observed_reply: string;
  decision: Record<string, unknown> | null;
  extracted_details: Record<string, unknown> | null;
  retrieved_source_ids: string[];
  alternatives_count: number;
  db_assertions: Record<string, unknown>;
  llm_mode: string;
}

export interface VoiceProvidersInfo {
  tts: {
    active_default: string;
    providers: Array<{
      id: string;
      label: string;
      configured: boolean;
      model: string;
      voices: Array<{ id: string; label: string; gender: string; lang: string }>;
    }>;
  };
  stt: {
    active_default: string;
    providers: Array<{ id: string; label: string; configured: boolean; model: string }>;
  };
  limits: {
    max_concurrent_voice_calls: number;
    max_call_duration_seconds: number;
    max_audio_bytes: number;
  };
}

export interface TurnLatencyMetrics {
  stt_ms: number;
  agent_ms: number;
  tts_ms: number;
  total_ms: number;
  tts_provider?: string;
  cached?: boolean;
}

export const api = {
  health: () => req<HealthInfo>("/health"),
  overview: () => req<OverviewData>("/overview"),
  visits: () => req<VisitItem[]>("/visits"),
  schedule: () => req<{ visit_date: string; schedule: unknown[]; slots: SlotGridItem[] }>("/schedule"),
  waitlist: () => req<WaitlistItem[]>("/waitlist"),
  respondWaitlist: (id: number, accepted: boolean) =>
    req(`/waitlist/${id}/respond`, {
      method: "POST",
      body: JSON.stringify({ event_id: `wl-${id}-${Date.now()}`, accepted }),
    }),
  handoffs: () => req<HandoffItem[]>("/handoffs"),
  resolveHandoff: (id: number, payload: { resolution_note: string; action: string; new_slot_id?: number | null }) =>
    req(`/handoffs/${id}/resolve`, { method: "POST", body: JSON.stringify(payload) }),
  runs: (limit = 30) => req<RunSummary[]>(`/runs?limit=${limit}`),
  getRun: (runId: string) => req<RunState>(`/runs/${runId}`),
  runLogs: (runId: string) => req<RunLogs>(`/runs/${runId}/logs`),
  startRun: (visit_id: number) =>
    req<RunState>("/runs", {
      method: "POST",
      body: JSON.stringify({ visit_id, event_id: `ui-start-${visit_id}-${Date.now()}` }),
    }),
  submitResponse: (
    run_id: string,
    payload: { input_type: string; value?: string; slot_id?: number; event_id?: string }
  ) =>
    req<RunState>(`/runs/${run_id}/responses`, {
      method: "POST",
      body: JSON.stringify({
        event_id: payload.event_id || `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        input_type: payload.input_type,
        value: payload.value ?? "",
        slot_id: payload.slot_id,
      }),
    }),
  knowledge: () =>
    req<{
      mock_prices_disclaimer: string;
      embedding_mode: string;
      documents: Array<{ id: string; content: string; metadata: Record<string, unknown> }>;
    }>("/knowledge"),
  queryKnowledge: (query: string) =>
    req<{
      supported: boolean;
      answer: string;
      source_ids: string[];
      requires_handoff: boolean;
      reason: string;
      documents: Array<{ source_id: string; content: string; score: number }>;
    }>("/knowledge/query", { method: "POST", body: JSON.stringify({ query, top_k: 3 }) }),
  decisions: (handoffOnly = false) =>
    req<{ mongodb_available: boolean; error?: string; decisions: Array<Record<string, unknown>> }>(
      `/logs/decisions?human_handoff_only=${handoffOnly}`
    ),
  testCases: () => req<ValidationScenarioSpec[]>("/tests/cases"),
  runTestCase: (caseId: number) => req<CaseResult>(`/tests/${caseId}/run`, { method: "POST" }),
  seedReset: () => req("/admin/seed?reset=true", { method: "POST" }),
  flushOutbox: () => req<{ processed: number; delivered: number; failed: number }>("/admin/outbox/flush", { method: "POST" }),
  voiceProviders: () => req<VoiceProvidersInfo>("/voice/providers"),
  voiceTTS: (payload: {
    text: string;
    provider?: string;
    language?: string;
    voice_id?: string;
    speed?: number;
    stability?: number;
  }) =>
    req<{
      provider: string;
      model: string;
      voice: string;
      mime_type: string;
      audio_base64: string | null;
      spoken_text: string;
      latency_ms: number;
      cached: boolean;
      fallback_to_browser: boolean;
      error: string | null;
    }>("/voice/tts", { method: "POST", body: JSON.stringify(payload) }),
};
