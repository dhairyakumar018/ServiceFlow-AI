# Contributing to ServiceFlow AI

Thank you for your interest in contributing to ServiceFlow AI.

## Development Setup

1. Clone the repository and copy `.env.example` to `.env` (leave API keys blank for deterministic mock mode).
2. Start PostgreSQL 16 and MongoDB 7:
   ```bash
   docker compose up -d --wait
   ```
3. Set up the Python environment (Python 3.11+ recommended):
   ```bash
   python -m venv .venv
   # Windows: .venv\Scripts\activate
   # Linux/macOS: source .venv/bin/activate
   pip install -r backend/requirements.txt
   ```
4. Apply migrations and seed synthetic demo data:
   ```bash
   python -m alembic -c backend/alembic.ini upgrade head
   python -m backend.app.database.seed
   ```
5. Install frontend dependencies:
   ```bash
   npm --prefix frontend install
   ```

## Branch Naming

Use short, descriptive prefixes:

- `feat/<short-description>` — new capabilities
- `fix/<short-description>` — bug fixes
- `docs/<short-description>` — documentation updates
- `test/<short-description>` — test coverage improvements
- `ci/<short-description>` — CI/CD workflow changes
- `security/<short-description>` — security hardening

## Coding Standards

- Keep business rules, safety checks, and database writes in deterministic Python modules (`backend/app/services/`) — separate from LLM prompts and FastAPI routes.
- Validate all structured LLM outputs with Pydantic models.
- Never commit API keys, `.env` files, personal data, or unverified test output.
- Keep frontend components typed with TypeScript strict mode (`tsc`).

## Test Requirements

Before opening a pull request, ensure:

1. Backend tests pass against real PostgreSQL and MongoDB (mock LLM mode works with no API keys):
   ```bash
   LLM_MODE=mock python -m pytest backend/tests/ -v
   ```
2. Frontend compiles cleanly:
   ```bash
   npm --prefix frontend run build
   ```
3. Any new scheduling invariant, guardrail, or RAG edge case includes a focused test.

## Pull Request Expectations

- Explain **what** changed, **why**, and **how** it was verified.
- Note clearly whether tests ran in deterministic `mock` mode or `live` LLM mode.
- Keep changes minimal and scoped to a single concern.
