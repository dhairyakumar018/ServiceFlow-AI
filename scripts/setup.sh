#!/usr/bin/env bash
set -euo pipefail

echo "1. Creating .env from .env.example if missing..."
[ -f .env ] || cp .env.example .env

echo "2. Creating Python venv and installing backend dependencies..."
python3.11 -m venv .venv || python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r backend/requirements.txt

echo "3. Installing frontend dependencies..."
npm --prefix frontend install

echo "4. Starting PostgreSQL and MongoDB..."
docker compose up -d

echo "5. Running migrations and seed script..."
.venv/bin/alembic -c backend/alembic.ini upgrade head
.venv/bin/python -m backend.app.database.seed

echo "Done! Start backend & frontend:"
echo "  Backend:  .venv/bin/uvicorn backend.app.api.main:app --reload --port 8000"
echo "  Frontend: npm --prefix frontend run dev"
