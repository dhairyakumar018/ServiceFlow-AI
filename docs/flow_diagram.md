# ServiceFlow AI — Agent Flow Diagram

Implemented in [backend/app/graph/workflow.py](../backend/app/graph/workflow.py) using a real LangGraph `StateGraph` with shared typed state (`AgentState`), `MemorySaver` checkpointing keyed by `thread_id`, PostgreSQL `graph_runs` snapshot persistence, and bounded retries (`MAX_CALL_RETRIES=2`, `MAX_CLARIFICATIONS=2`, `MAX_LLM_RETRIES=2`, `recursion_limit=20`).

```mermaid
flowchart TD
    START([API / Simulator Turn]) --> Entry{input_type == 'start'?}
    Entry -->|Yes| Calling[Calling Agent<br/>Opening prompt or DNC check]
    Entry -->|No| Validation[Validation Node<br/>Log call_response idempotently]

    Calling -->|Already opted_out| Persist
    Calling -->|Awaiting response| Persist

    Validation -->|Keypad 2 Cancel| Decision[Decision Agent — node: decision_agent<br/>Transactional PostgreSQL writes]
    Validation -->|Keypad 1 or 3| Persist
    Validation -->|Keypad 7 or no_answer| Retry[Retry Node<br/>Bounded retry, retain booking]
    Validation -->|Opt-out text| OptOut[Opt-Out Node<br/>do_not_call=true, NO cancel]
    Validation -->|Prompt injection| Handoff[Human Handoff Node<br/>handoff_cases priority queue]
    Validation -->|accept_slot| Decision
    Validation -->|Free text / safety| Detail[Detail Agent<br/>LangChain structured JSON<br/>+ deterministic guardrails]

    Retry -->|<= MAX_CALL_RETRIES| Persist
    Retry -->|Exhausted| Handoff

    Detail --> SafetyCheck{Safety & Intent Router}
    SafetyCheck -->|Burning smell / smoke / spark| Handoff
    SafetyCheck -->|Opt-out| OptOut
    SafetyCheck -->|LLM validation exhausted| Handoff
    SafetyCheck -->|Contradiction or vague time| Clarify[Clarify Node<br/>No invented slot / no invalid confirm]
    SafetyCheck -->|FAQ or exact repair cost| RAG[ChromaDB RAG Node<br/>FAQ-01..FAQ-07 citations]
    SafetyCheck -->|Valid confirm / cancel / reschedule| Decision

    Clarify -->|<= MAX_CLARIFICATIONS| Persist
    Clarify -->|Exhausted| Handoff

    RAG -->|Supported FAQ| Persist
    RAG -->|Unknown / Exact Repair Cost| Handoff

    Decision -->|Confirmed / Cancelled / Rescheduled<br/>or Alternatives Offered| Persist
    Decision -->|No compatible slots left| Handoff

    OptOut --> Persist
    Handoff --> Persist
    Persist[Persist Node<br/>PostgreSQL Outbox Events<br/>→ Reliable MongoDB Upsert Sync] --> END([END / Return State])
```

## Key Control Properties
- **Trusted identity**: `customer_id`, `visit_id`, and `run_id` always come from application state, never from LLM output.
- **Deterministic safety & writes**: Burning smell, opt-out, contradiction, vague-time, prompt-injection checks, and every database write run in deterministic Python code — never directly from an LLM.
- **Idempotency**: Every turn carries a unique `event_id` enforced by `UNIQUE(event_id)` in PostgreSQL `call_responses` and unique `event_key` in MongoDB collections.
- **No false cross-DB atomicity**: PostgreSQL commits business state + `outbox_events` atomically; `flush_outbox()` delivers documents to MongoDB with retry on temporary outage.
