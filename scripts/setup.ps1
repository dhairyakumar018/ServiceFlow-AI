# One-command setup helper for Windows PowerShell
$ErrorActionPreference = "Stop"

Write-Host "1. Creating .env from .env.example if missing..."
if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "   Created .env — add GOOGLE_API_KEY / LANGSMITH_API_KEY locally if using live mode."
}

Write-Host "2. Creating Python virtual environment (.venv)..."
if (-not (Test-Path ".venv")) {
    if (Get-Command uv -ErrorAction SilentlyContinue) {
        uv venv .venv --python 3.12
    } else {
        python -m venv .venv
    }
}

Write-Host "3. Installing pinned backend dependencies..."
if (Get-Command uv -ErrorAction SilentlyContinue) {
    uv pip install --python .venv\Scripts\python.exe -r backend\requirements.txt
} else {
    .venv\Scripts\pip.exe install -r backend\requirements.txt
}

Write-Host "4. Installing frontend dependencies..."
npm --prefix frontend install

Write-Host "5. Starting PostgreSQL and MongoDB via Docker Compose (requires Docker Desktop running)..."
docker compose up -d

Write-Host "6. Running Alembic migrations and seeding 10 visits, 3 technicians, 4 waitlisted customers..."
.venv\Scripts\python.exe -m alembic -c backend\alembic.ini upgrade head
.venv\Scripts\python.exe -m backend.app.database.seed

Write-Host "`nSetup complete! Start backend and frontend in separate terminals:"
Write-Host "  Backend:  .venv\Scripts\python.exe -m uvicorn backend.app.api.main:app --reload --port 8000"
Write-Host "  Frontend: npm --prefix frontend run dev"
