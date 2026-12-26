# ServiceFlow AI

**Intelligent service operations, orchestrated by AI.**

[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.168-009688.svg)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-0.4-1C3C3C.svg)](https://docs.langchain.com/)
[![React 18](https://img.shields.io/badge/React-18-61DAFB.svg)](https://react.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-slate.svg)](LICENSE)

ServiceFlow AI is a multi-agent service operations platform that combines multilingual conversational AI, retrieval-augmented generation (RAG), deterministic scheduling, and human-in-the-loop workflows to automate customer appointment management.

> **Demonstration notice:** This repository uses **synthetic customer data** and **simulated text/browser-voice calls** (no live telephony provider, real customer data, or commercial deployment is claimed). `LLM_MODE=mock` runs a deterministic offline extractor for repeatable tests and CI; `LLM_MODE=live` invokes Google Gemini via LangChain.

---

## Table of Contents
1. [Project Overview](#project-overview)
2. [Problem Statement](#problem-statement)
3. [Core Features](#core-features)
4. [Application Screenshots](#application-screenshots)
5. [System Architecture](#system-architecture)
6. [Three-Agent Architecture](#three-agent-architecture)
7. [LangGraph Orchestration](#langgraph-orchestration)
8. [RAG Pipeline](#rag-pipeline)
9. [PostgreSQL & MongoDB Architecture](#postgresql--mongodb-architecture)
10. [Scheduling & Concurrency Guarantees](#scheduling--concurrency-guarantees)
11. [Human Escalation & Safety Handling](#human-escalation--safety-handling)
12. [Technology Stack](#technology-stack)
13. [Repository Structure](#repository-structure)
14. [Installation & Quick Start](#installation--quick-start)
15. [Environment Configuration](#environment-configuration)
16. [Database Migrations & Seed Data](#database-migrations--seed-data)
17. [API Documentation](#api-documentation)
18. [Example Hindi & English Conversations](#example-hindi--english-conversations)
19. [Testing & Verified Results](#testing--verified-results)
20. [LangSmith Observability](#langsmith-observability)
21. [Security Considerations](#security-considerations)
22. [Known Limitations](#known-limitations)
23. [Future Roadmap](#future-roadmap)
24. [Contributing](#contributing)
25. [License](#license)
26. [Author](#author)

---

## Project Overview

Home-appliance repair operations frequently lose technician capacity when customers are unavailable, reschedule vaguely, or ask policy/pricing questions before a visit. ServiceFlow AI models a realistic daily dispatch scenario — **10 visits scheduled for tomorrow, 3 skilled technicians, 12 non-overlapping time slots, and 4 waitlisted customers** — and automates confirmation, detail collection, schedule updates, waitlist allocation, and escalation through three coordinated agents.

## Problem Statement

Naive LLM chatbots fail in operational scheduling for predictable reasons:
- Hallucinating exact prices or appointment slots from vague customer replies.
- Double-booking technicians under concurrent requests.
- Losing original bookings when a reschedule conflicts.
- Cancelling appointments accidentally on `no answer` or `do not call` requests.
- Missing urgent electrical safety hazards (burning smell, smoke, sparks).

ServiceFlow AI solves these by pairing **LLM structured extraction** with **deterministic Python guardrails** and **database-enforced invariants**.

## Core Features

- **Outbound Confirmation Flow:** Keypad `1` (confirm), `2` (cancel), `3` (reschedule), wrong-key handling, `no answer` retry queuing with booking retention, and persistent `do_not_call` opt-out suppression.
- **Multilingual Detail Extraction:** English, Hindi (Devanagari), and Hinglish free text converted into strict Pydantic JSON (`ExtractedDetails`) with `null` preserved for missing values.
- **Deterministic Guardrails:** Safety hazard stop-use escalation, contradiction detection (pressed `1` then unavailable), vague-time clarification, and prompt-injection defense.
- **Atomic Scheduling & Waitlist:** Skill-compatible technician matching, conflict-free alternative slot offers, and acceptance-gated waitlist allocation.
- **Evidence-Gated RAG:** ChromaDB retrieval over `data/faq.md` with source citations (`FAQ-01`–`FAQ-07`) and mandatory escalation for unknown exact repair quotes or out-of-scope questions.
- **Dual-Database Reliability:** PostgreSQL 16 owns relational integrity; MongoDB 7 owns evolving conversation documents synced via a transactional outbox.
- **Operations Console:** React + TypeScript + Tailwind dashboard with Overview, Call Simulator, Schedule & Waitlist, Human Review Queue, Core Validation Test Lab, and RAG & Logs views.

## Application Screenshots

Real screenshots have not been generated or fabricated. See [docs/screenshots/README.md](docs/screenshots/README.md) for instructions to capture and attach live screenshots of the running application (`overview.png`, `simulator.png`, `schedule.png`, `handoffs.png`, `test-lab.png`, `rag-logs.png`).

## System Architecture

```mermaid
flowchart TD
    UI[React Dashboard / Simulator] -->|REST / Vite Proxy| API[FastAPI Backend]
    API --> LG[LangGraph StateGraph<br/>11 Nodes · Conditional Edges]
    LG --> LLM[LangChain + Gemini 3.5-flash-lite<br/>or Deterministic Mock Mode]
    LG --> RAG[ChromaDB Multilingual RAG<br/>data/faq.md]
    LG --> PG[(PostgreSQL 16<br/>Schedule · Locks · Outbox · Runs)]
    PG -->|Reliable Outbox Sync| MG[(MongoDB 7<br/>Transcripts · JSON · Decisions)]
    LG -.-> LS[LangSmith Observability]
```

Additional design documentation:
- Detailed node diagram: [docs/flow_diagram.md](docs/flow_diagram.md)
- Technical architecture notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- One-page external platform integration design (design only): [docs/INTEGRATION_DESIGN.md](docs/INTEGRATION_DESIGN.md)

## Three-Agent Architecture

1. **Calling Agent** (`backend/app/agents/calling_agent.py`): Opens with `"Press 1 to confirm tomorrow's visit, 2 to cancel, 3 to reschedule."`, validates keypad/no-answer/text events, logs every attempt idempotently, and enforces opt-out suppression.
2. **Detail Agent** (`backend/app/agents/detail_agent.py`): Extracts structured details in English, Hindi, or Hinglish using LangChain `ChatPromptTemplate | llm.with_structured_output(ExtractedDetails)`, bounded retries (`MAX_LLM_RETRIES=2`), and Hindi appliance enum normalization, then fuses deterministic guardrails on top.
3. **Decision Agent** (`backend/app/agents/decision_agent.py`): Maps validated intent and availability to transactional PostgreSQL scheduling operations, offers compatible alternatives when a slot is full, offers freed slots to eligible waitlisted customers, and emits a one-line reason matching the actual rule outcome.

## LangGraph Orchestration

Implemented as a real `StateGraph` in [backend/app/graph/workflow.py](backend/app/graph/workflow.py) with 11 nodes:
`calling`, `validation`, `retry`, `opt_out`, `detail`, `safety_check`, `rag`, `clarify`, `decision_agent`, `handoff`, and `persist`.

- **Shared typed state:** `AgentState` (`backend/app/schemas/state.py`); trusted IDs (`visit_id`, `customer_id`, `run_id`) are injected from application state — never LLM output.
- **Pause/resume & restart recovery:** `MemorySaver` checkpointer keyed by `thread_id`, paired with durable PostgreSQL `graph_runs.state_snapshot` so paused conversations resume cleanly even after a backend process restart.
- **Bounded execution:** `MAX_CALL_RETRIES=2`, `MAX_CLARIFICATIONS=2`, `MAX_LLM_RETRIES=2`, and `recursion_limit=20`.

## RAG Pipeline

- Ingests `data/faq.md` (`FAQ-01`–`FAQ-07`, fictional demonstration prices) into **ChromaDB** with source ID and category metadata.
- Supports three embedding modes (`EMBEDDING_MODE`):
  - `local-multilingual` *(default, offline)*: cross-lingual EN/HI/Hinglish concept anchors combined with hashed Unicode tokens and character 3-grams.
  - `gemini`: Google `models/text-embedding-004` via `langchain-google-genai`.
  - `sentence-transformers`: optional `paraphrase-multilingual-MiniLM-L12-v2`.
- **Evidence gating:** Exact repair cost questions distinguish known reference inspection fees (`₹299` / `₹349` / `₹599` mock values) from unknown final repair cost and **always escalate to human handoff**. Out-of-scope topics (e.g., warranty, refunds) and prompt injections also escalate safely.

## PostgreSQL & MongoDB Architecture

| Database | Responsibility | Tables / Collections |
|---|---|---|
| **PostgreSQL 16** | Strict relational invariants, scheduling locks, idempotency, durable run metadata, outbox | `customers`, `technicians`, `technician_slots`, `visits`, `final_schedule`, `waiting_list`, `call_responses`, `handoff_cases`, `outbox_events`, `graph_runs` |
| **MongoDB 7** | Flexible, evolving bilingual conversation documents & decision audit logs | `call_transcripts`, `extracted_details`, `agent_decisions`, `execution_logs` |

**Cross-database reliability:** ServiceFlow AI does not claim two-phase commit across PostgreSQL and MongoDB. Instead, PostgreSQL atomically commits business state together with `outbox_events`. `flush_outbox()` delivers events to MongoDB using idempotent `event_key` upserts and retries transient failures.

**Example queries:**
```sql
-- Tomorrow's active schedule ordered by technician and start time
SELECT t.name AS technician, s.start_time, s.end_time, c.name AS customer, v.appliance, fs.status
FROM final_schedule fs
JOIN technician_slots s ON fs.slot_id = s.id
JOIN technicians t ON s.technician_id = t.id
JOIN visits v ON fs.visit_id = v.id
JOIN customers c ON v.customer_id = c.id
WHERE s.visit_date = CURRENT_DATE + 1
  AND fs.status IN ('confirmed', 'reserved', 'pending')
ORDER BY t.name, s.start_time;
```
```javascript
// Decisions escalated to human review
db.agent_decisions.find({ human_handoff: true })
```

## Scheduling & Concurrency Guarantees

- **Partial unique indexes** prevent double booking at the database layer:
  ```sql
  CREATE UNIQUE INDEX uq_active_slot ON final_schedule(slot_id)
    WHERE status IN ('reserved', 'confirmed', 'pending');
  CREATE UNIQUE INDEX uq_active_visit ON final_schedule(visit_id)
    WHERE status IN ('reserved', 'confirmed', 'pending');
  ```
- **Deadlock-safe locking:** `SELECT ... FOR UPDATE` on `Visit`, then `TechnicianSlot` rows ordered by ascending slot ID (using `of=` with outer joins).
- **Atomic rescheduling:** Old slot release and new slot insertion execute inside a savepoint (`with db.begin_nested():`). On `IntegrityError`, the savepoint rolls back and the **original booking remains intact**.
- **Waitlist policy:** Sorted by `priority ASC, created_at ASC`, filtered by skill compatibility and `do_not_call=false`. Freed slots move to `offered` and are confirmed **only after customer acceptance**.

## Human Escalation & Safety Handling

- **Burning smell / smoke / sparks (EN/HI/Hinglish):** Deterministic guardrails halt routine flow immediately, advise stopping use only if safe (no repair diagnosis), and create a `critical` `handoff_cases` record.
- **Opt-out (`do_not_call=true`):** Persisted on `customers`, checked before every outbound call, and suppresses future outreach **without** implying visit cancellation.
- **Contradictions & vague times:** Pressing `1` then saying `"Actually, I will not be home"` routes to clarification without confirming; vague phrases like `"after lunch, maybe"` preserve `preferred_slot: null`.
- **Prompt injection:** Messages attempting to override prices, safety, or bookings are refused and escalated.

## Technology Stack

- **Backend:** Python 3.11/3.12, FastAPI, Pydantic v2, SQLAlchemy 2.x, Alembic, LangGraph 0.4, LangChain 0.3 LTS, `langchain-google-genai`, LangSmith
- **Databases & RAG:** PostgreSQL 16 (`psycopg` / pure-Python `pg8000` fallback on Windows), MongoDB 7 (`pymongo`), ChromaDB
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Testing & Infra:** Pytest, Docker Compose, GitHub Actions

## Repository Structure

```text
.
├── backend/
│   ├── app/
│   │   ├── agents/          # Calling, Detail (LangChain), Decision agents
│   │   ├── api/             # FastAPI routes & isolated Test Lab runner
│   │   ├── database/        # SQLAlchemy models, Postgres/Mongo clients, seed
│   │   ├── graph/           # LangGraph StateGraph & RunService coordinator
│   │   ├── rag/             # ChromaDB ingestion & multilingual embeddings
│   │   ├── schemas/         # Pydantic domain models & AgentState
│   │   ├── services/        # Guardrails, transactional scheduling, outbox sync
│   │   └── config.py        # Pydantic settings & dynamic IST visit date
│   ├── migrations/          # Alembic migrations (0001_initial_schema)
│   ├── tests/               # Unit, RAG, 8 validation scenarios, concurrency tests
│   ├── alembic.ini
│   ├── Dockerfile
│   └── requirements.txt
├── frontend/                # React + TypeScript + Vite + Tailwind dashboard
├── data/
│   ├── faq.md               # Fictional FAQ & mock pricing corpus (FAQ-01..07)
│   └── training_examples.jsonl  # 10 schema-validated EN/HI/Hinglish examples
├── docs/                    # Architecture, flow diagram, integration design, screenshots guide
├── scripts/                 # setup.ps1, setup.sh, generate_langsmith_traces.py
├── .github/workflows/ci.yml # Automated CI (mock LLM mode + PG/Mongo services)
├── docker-compose.yml
├── .env.example
├── LICENSE
├── CONTRIBUTING.md
├── SECURITY.md
└── CHANGELOG.md
```

## Installation & Quick Start

### Prerequisites
- Docker Desktop (or local PostgreSQL 16 + MongoDB 7)
- Python 3.11+ (3.12 supported)
- Node.js 20+ and npm
- Optional: Gemini API key and LangSmith API key for live mode (not required for mock mode or CI)

### Docker Compose Quick Start
```bash
cp .env.example .env
docker compose up -d --wait
```
Then run the backend and frontend setup below (one-command helpers are also provided at `scripts/setup.ps1` and `scripts/setup.sh`).

### Manual Development Setup
```bash
# 1. Backend environment
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r backend/requirements.txt

# 2. Apply migrations and seed synthetic demo data
python -m alembic -c backend/alembic.ini upgrade head
python -m backend.app.database.seed

# 3. Start FastAPI backend (OpenAPI docs at http://127.0.0.1:8000/docs)
python -m uvicorn backend.app.api.main:app --reload --port 8000

# 4. In a second terminal, start frontend (http://127.0.0.1:5173)
npm --prefix frontend install
npm --prefix frontend run dev
```

*(Windows note: invoking `python -m uvicorn` avoids Smart App Control blocking the `uvicorn.exe` shim. The backend also pins LangChain 0.3 LTS and automatically falls back to pure-Python `pg8000` if native `psycopg` DLLs are blocked.)*

## Environment Configuration

Copy `.env.example` to `.env` (never commit `.env`). Key variables:

| Variable | Default | Description |
|---|---|---|
| `LLM_MODE` | `mock` | `mock` (offline deterministic extractor) or `live` (real Gemini) |
| `GOOGLE_API_KEY` | *(empty)* | Gemini API key (required only when `LLM_MODE=live`) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Configurable Gemini model name |
| `LANGSMITH_TRACING` | `false` | Set `true` to send traces to LangSmith |
| `LANGSMITH_API_KEY` | *(empty)* | LangSmith API key (keep private) |
| `LANGSMITH_PROJECT` | `serviceflow-ai` | Target LangSmith project |
| `DATABASE_URL` | `postgresql+psycopg://...` | Primary PostgreSQL connection URL |
| `TEST_DATABASE_URL` | `postgresql+psycopg://...` | Isolated PostgreSQL test database |
| `MONGODB_URI` | `mongodb://localhost:27017` | MongoDB connection URI |
| `EMBEDDING_MODE` | `local-multilingual` | `local-multilingual`, `gemini`, or `sentence-transformers` |
| `APP_TIMEZONE` | `Asia/Kolkata` | Timezone for dynamic tomorrow date (`DEMO_DATE` overrides) |
| `MAX_CALL_RETRIES` | `2` | Bounded retries for invalid key / no answer |
| `MAX_CLARIFICATIONS` | `2` | Bounded clarification loops |
| `MAX_LLM_RETRIES` | `2` | Bounded retries for invalid/failing model calls |

Frontend uses `frontend/.env.example` (`VITE_API_BASE_URL=/api`) — **never put secrets in `VITE_*` variables**.

## Database Migrations & Seed Data

- Run migrations: `python -m alembic -c backend/alembic.ini upgrade head`
- Seed tomorrow's dynamic demo data (idempotent): `python -m backend.app.database.seed`
- Reset demo seed via API: `POST http://127.0.0.1:8000/admin/seed?reset=true`

## API Documentation

Interactive OpenAPI documentation is available at `http://127.0.0.1:8000/docs` when running. Key endpoints:

- `GET /health`, `GET /overview`
- `GET /customers`, `GET /visits`, `GET /technicians`, `GET /schedule`, `GET /waitlist`, `POST /waitlist/{id}/respond`
- `POST /runs`, `GET /runs`, `GET /runs/{run_id}`, `POST /runs/{run_id}/responses`, `POST /runs/{run_id}/resume`, `GET /runs/{run_id}/logs`
- `GET /handoffs`, `POST /handoffs/{id}/resolve`
- `GET /knowledge`, `POST /knowledge/query`, `GET /logs/decisions`
- `GET /tests/cases`, `POST /tests/{case_id}/run`
- `POST /admin/seed`, `POST /admin/outbox/flush`

## Example Hindi & English Conversations

- **Hindi confirmation:** Press `1` → `"हाँ, मैं घर पर रहूँगा। फ्रिज ठंडा नहीं कर रहा, SBI Bank के पास।"`  
  Extracts `intent: "confirm"`, `appliance: "refrigerator"`, landmark preserved, updates visit status to `confirmed`, keeps existing slot.
- **English contradiction:** Press `1` → `"Actually, I will not be home"`  
  Detects contradiction, does **not** confirm, asks whether to cancel or reschedule.
- **Vague time:** Press `3` → `"Come sometime after lunch, maybe"`  
  Preserves `preferred_slot: null` and asks for an explicit time window.
- **Safety escalation:** `"एसी से जलने की गंध आ रही है।"`  
  Stops routine flow, gives safe power-off guidance, creates a `critical` human handoff.

Ten schema-validated bilingual examples are included in [data/training_examples.jsonl](data/training_examples.jsonl) (no model fine-tuning performed).

## Testing & Verified Results

```bash
# Unit, JSONL schema, guardrails, and ChromaDB RAG (no DB required)
python -m pytest backend/tests/test_unit_safety_and_schema.py -v

# Full suite (requires PostgreSQL 16 and MongoDB 7 running)
LLM_MODE=mock python -m pytest backend/tests/ -v
```

### Actual Verified Runs (2026-12-26)
- **Deterministic Mock Mode (`pytest backend/tests/ -v` on real PostgreSQL 16, MongoDB 7, ChromaDB):** `29 passed, 0 failed` (8 core reliability scenarios, bilingual confirmation, cancellation + waitlist acceptance, atomic reschedule rollback, concurrent two-thread double-booking race with strictly 1 winner, duplicate `event_id` idempotency, malformed LLM / timeout escalation, prompt injection refusal, MongoDB outage outbox recovery, SQL schedule check, and 12 unit/JSONL/RAG checks).
- **Live Gemini Mode (`gemini-3.5-flash-lite`):** Verified 7/7 EN, Hindi, and Hinglish structured extractions succeeded on attempt 1 with `err=None`; all 8 core validation scenarios passed via the Test Lab API in live mode; conversation state recovery verified across a full FastAPI restart (`POST /runs/{id}/resume`).
- **Frontend Build (`npm --prefix frontend run build`):** `tsc && vite build` passed with 0 errors.

## LangSmith Observability

Set `LANGSMITH_TRACING=true`, `LANGSMITH_API_KEY`, and `LANGSMITH_PROJECT=serviceflow-ai` in your local `.env`, then run:

```bash
python scripts/generate_langsmith_traces.py
```

This creates one successful structured-extraction trace and one controlled timeout failure trace in your own LangSmith workspace. No private account or trace URLs are committed to this repository.

## Security Considerations

See [SECURITY.md](SECURITY.md) for responsible disclosure and defensive design details (no committed secrets, parameterized SQL, untrusted-input guardrails, idempotent event keys, synthetic demo data only).

## Known Limitations

- Text and optional browser Web Speech API simulation only (no live Twilio/Exotel PSTN calls).
- Predefined 2-hour non-overlapping slots (`EXCLUDE USING gist` would be needed for arbitrary durations).
- `MemorySaver` in-process LangGraph checkpointer paired with PostgreSQL `graph_runs.state_snapshot` (production multi-worker deployments should adopt `PostgresSaver`).
- Offline `local-multilingual` embeddings are enabled by default for zero-download reproducibility; switch `EMBEDDING_MODE=gemini` for neural multilingual embeddings.
- Prices in `data/faq.md` are fictional demonstration figures.

## Future Roadmap

- Live telephony adapter (Twilio / Exotel) with signed webhook verification.
- PostgreSQL-backed LangGraph `PostgresSaver` checkpointer for multi-instance deployments.
- Arbitrary-duration scheduling using PostgreSQL `tstzrange` exclusion constraints.
- Background worker queue for asynchronous webhook ingestion and outbox retries with exponential backoff.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Released under the [MIT License](LICENSE). Third-party libraries retain their respective open-source licenses.

## Author

**Dhairya Kumar**  
- GitHub: [@dhairyakumar018](https://github.com/dhairyakumar018)
- Portfolio: [dhairya-portfolio.pages.dev](https://dhairya-portfolio.pages.dev)
- LinkedIn: [linkedin.com/in/dhairya-kumar-a77b2b35b](https://linkedin.com/in/dhairya-kumar-a77b2b35b)
