# One-Page Integration Design — ServiceFlow AI (Design Only, No Live Platform Code)

How ServiceFlow AI plugs into an existing home-appliance repair booking platform (CRM / Field Service Management) **without** modifying core platform booking rules.

```mermaid
flowchart LR
    BP[Existing Booking Platform<br/>External Bookings & CRM] -->|1. Daily Batch / REST API<br/>Booked visits, techs, waitlist| IA[Integration Adapter<br/>Auth · Rate Limit · Mapping]
    IA -->|2. Queue Confirmation Runs| LG[LangGraph Agent Service<br/>Calling · Detail · Decision · RAG]
    LG <-->|3. Outbound / Simulator| TEL[Telephony Provider<br/>Twilio / Exotel Adapter]
    TEL -->|4. Signed Webhook<br/>DTMF · Transcript · No-Answer| IA
    LG <--> PG[(Local PostgreSQL<br/>Schedule, Lock, Outbox)]
    PG -->|5. Reliable Outbox Sync| MG[(MongoDB<br/>Transcripts, JSON, Decisions)]
    LG -->|6. Critical / Unknown Cases| OPS[Human Operator Desk<br/>Priority Queue]
    PG -->|7. Versioned Status Update<br/>Idempotency-Key Header| IA
    IA -->|8. Patch Booking Status| BP
    LG -.-> LS[LangSmith Monitoring<br/>PII Redacted Traces]
```

## 1. Ownership & APIs
- **Existing Booking Platform owns**: external `booking_id`, customer billing, SLA timers, master technician roster, final customer notifications.
- **ServiceFlow PostgreSQL owns**: orchestration state, proposed slot changes, `call_responses`, `handoff_cases`, and `outbox_events`.
- **Inbound APIs (Platform → Adapter)**: `POST /internal/sync/visits`, `POST /internal/sync/technicians`, `POST /internal/sync/waitlist` (synced before the daily confirmation wave).
- **Outbound APIs (Adapter → Platform)**: `PATCH /v1/bookings/{external_id}` carrying `Idempotency-Key`, `expected_version`, `status`, `new_slot`, `problem_summary`, `landmark`, and `decision_reason`.

## 2. Webhooks (Telephony → Adapter)
- Endpoints: `POST /webhooks/telephony/dtmf`, `POST /webhooks/telephony/transcript`, `POST /webhooks/telephony/status`.
- **Security**: Verify HMAC signature (`X-Twilio-Signature` / provider HMAC), reject stale timestamps (>5 min replay window), and require a unique `event_id`.
- **Fast Ack**: Validate signature + persist raw event → return `202 Accepted` immediately; process LangGraph asynchronously via worker queue.

## 3. Core Database Tables
| Store | Key Tables / Collections | Integrity Guarantee |
|---|---|---|
| PostgreSQL | `customers`, `technicians`, `technician_slots`, `visits`, `final_schedule`, `waiting_list`, `call_responses`, `handoff_cases`, `outbox_events`, `graph_runs` | `SELECT ... FOR UPDATE`, partial unique indexes `uq_active_slot` / `uq_active_visit`, `UNIQUE(event_id)` |
| MongoDB | `call_transcripts`, `extracted_details`, `agent_decisions`, `execution_logs` | Unique `event_key` for idempotent upserts; flexible bilingual conversation documents |

## 4. Failure Handling & Reconciliation
- **Duplicate webhooks**: Ignored safely via `UNIQUE(event_id)` in `call_responses` — returns prior snapshot without double-processing.
- **Concurrent platform edits**: Optimistic locking via `expected_version`; on `409 Conflict`, re-fetch external booking and route to human review instead of overwriting.
- **Transient API / MongoDB outages**: PostgreSQL commits remain authoritative; `outbox_events` retries with bounded exponential backoff, dead-letters after max attempts, and alerts the operator desk.
- **LLM timeouts / malformed JSON**: Bounded retries (`MAX_LLM_RETRIES=2`), then deterministic fallback to human handoff with original booking preserved.

## 5. Privacy, Consent & Safety
- **Opt-out (`do_not_call=true`)**: Persisted globally and checked before every dial; suppresses future outreach without inferring visit cancellation.
- **Consented numbers only**: Real telephony dials only verified opted-in test/customer numbers.
- **Monitoring hygiene**: Phone numbers, street addresses, and raw customer identifiers are redacted before sending telemetry to LangSmith.
