# Changelog

All notable changes to ServiceFlow AI are documented in this file.

## [1.0.0] - 2026-12-26

### Added
- **Multi-agent LangGraph orchestration** (`StateGraph`) with 11 nodes (`calling`, `validation`, `retry`, `opt_out`, `detail`, `safety_check`, `rag`, `clarify`, `decision_agent`, `handoff`, `persist`), conditional edges, `thread_id` checkpointing, and durable PostgreSQL `graph_runs` state recovery across restarts.
- **Calling, Detail, and Decision agents** supporting English, Hindi (Devanagari), and Hinglish inputs via LangChain `ChatPromptTemplate` and Pydantic structured output (`gemini-3.5-flash-lite` in live mode; deterministic offline extractor in mock mode).
- **ChromaDB multilingual RAG pipeline** over fictional service FAQ/price data (`data/faq.md`) with source citations (`FAQ-01`–`FAQ-07`), unknown repair cost escalation, out-of-scope detection, and prompt-injection refusal.
- **PostgreSQL 16 scheduling engine** with Alembic migrations, row-level locking (`SELECT ... FOR UPDATE`), ascending lock order, savepoint-based atomic rescheduling, partial unique indexes (`uq_active_slot`, `uq_active_visit`), and acceptance-gated waitlist offers.
- **MongoDB 7 conversation and audit store** synced reliably via a PostgreSQL transactional outbox (`outbox_events`) with idempotent `event_key` upserts and retry recovery.
- **Deterministic safety and consent guardrails** for burning-smell/electrical hazards, `do_not_call` opt-out persistence without automatic cancellation, contradiction detection, and vague-time clarification.
- **FastAPI REST API** (27 endpoints with OpenAPI docs) and **React + TypeScript + Vite + Tailwind** operations dashboard covering overview metrics, interactive call simulator, technician schedule & waitlist, human review queue, isolated 8-scenario validation test lab, and RAG/decision logs.
- **Observability & CI**: LangSmith `@traceable` instrumentation, Docker Compose setup for PostgreSQL + MongoDB, GitHub Actions CI workflow, MIT license, and 29 automated tests (unit, schema/JSONL, RAG, 8 core reliability scenarios, concurrency race, rollback, idempotency, malformed LLM/timeout, prompt injection, and MongoDB outage recovery).
- **Cross-platform database compatibility**: pure-Python `pg8000` automatic fallback when native `psycopg` bindings are unavailable on Windows.
