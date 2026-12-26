#!/usr/bin/env sh
set -eu

echo "Running Alembic database migrations..."
python -m alembic -c backend/alembic.ini upgrade head

echo "Ensuring synthetic demo seed data exists (idempotent)..."
python -m backend.app.database.seed

echo "Starting ServiceFlow AI API on 0.0.0.0:${PORT:-8000}..."
exec uvicorn backend.app.api.main:app \
  --host 0.0.0.0 \
  --port "${PORT:-8000}" \
  --proxy-headers \
  --forwarded-allow-ips="*"
