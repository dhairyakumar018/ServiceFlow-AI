# Public Deployment Guide — ServiceFlow AI

Recommended free/low-cost architecture:
- **Frontend:** Cloudflare Pages (React + Vite static build, global HTTPS CDN)
- **Backend:** Render (Docker web service Blueprint via `render.yaml`, or Railway)
- **PostgreSQL:** Neon (serverless Postgres 16 with TLS)
- **MongoDB:** MongoDB Atlas (M0 free cluster)
- **Vector Store (RAG):** ChromaDB auto-initialized from `data/faq.md` during FastAPI startup lifespan (safe on ephemeral container storage)

> **Security rule:** Never expose `DATABASE_URL`, `MONGODB_URI`, `GOOGLE_API_KEY`, `LANGSMITH_API_KEY`, `ADMIN_API_KEY`, or `DEMO_LIVE_ACCESS_KEY` to the frontend (`VITE_*`). Only `VITE_API_BASE_URL` belongs in Cloudflare Pages.

---

## Hosting Free-Tier Limits & Tradeoffs

| Service | Free Tier | Known Limitation |
|---|---|---|
| **Cloudflare Pages** | Free (unlimited static bandwidth, HTTPS, custom domains) | Frontend static hosting only |
| **Render Free Web Service** | Free (512 MB RAM, auto-HTTPS) | Sleeps after 15 min idle (~30–60s cold start); ephemeral disk (mitigated by auto-re-ingesting `data/faq.md` on boot) |
| **Neon Free Postgres** | Free (0.5 GB storage, branching, TLS) | Scales to zero after idle; first query wakes DB |
| **MongoDB Atlas M0** | Free (512 MB storage, TLS) | Shared CPU; allow Render outbound IPs or `0.0.0.0/0` with strong SCRAM user password |

---

## Step 1: Provision Databases

### A. Neon (PostgreSQL 16)
1. Create a project in [Neon](https://neon.tech/) (database name: `serviceflow`).
2. Copy the pooled/direct connection string and replace the scheme prefix with `postgresql+psycopg://` (keeping `?sslmode=require`).
3. Create a second database (`serviceflow_test`) only if you plan to run the isolated admin test-lab endpoint remotely.

### B. MongoDB Atlas (M0)
1. Create an M0 free cluster in [MongoDB Atlas](https://www.mongodb.com/atlas).
2. Create a database user with strong random password (read/write to `serviceflow`).
3. Under **Network Access**, allow your backend host's egress IPs (or `0.0.0.0/0` if Render/Railway dynamic egress is used).
4. Copy the `mongodb+srv://...` URI.

---

## Step 2: Deploy Backend (Render Blueprint)

1. Push the repository (already on `github.com/dhairyakumar018/ServiceFlow-AI`).
2. In Render → **New → Blueprint**, select `ServiceFlow-AI` (uses `render.yaml`).
3. Supply the dashboard-only environment variables marked `sync: false`:
   - `DATABASE_URL` — Neon `postgresql+psycopg://...?sslmode=require`
   - `MONGODB_URI` — Atlas `mongodb+srv://...`
   - `CORS_ORIGINS` — exact Cloudflare Pages URL (e.g. `https://serviceflow-ai.pages.dev`) — **no trailing slash**
   - `GOOGLE_API_KEY` — optional; leave blank to stay purely mock, or set with `DEMO_LIVE_ACCESS_KEY` for protected live demos
   - `DEMO_LIVE_ACCESS_KEY` — random secret header required (`X-Demo-Live-Key`) to unlock live Gemini inside `PUBLIC_DEMO_MODE=true`
   - `LANGSMITH_API_KEY` — optional; set only if enabling `LANGSMITH_TRACING=true`
4. Render automatically runs `/app/backend/start.sh`:
   - Executes `python -m alembic -c backend/alembic.ini upgrade head`
   - Idempotently seeds tomorrow's 10 visits, 3 technicians, 12 slots, and 4 waitlisted customers
   - Starts `uvicorn` bound to `0.0.0.0:$PORT` with `--proxy-headers`
   - FastAPI startup lifespan automatically ingests `data/faq.md` into ChromaDB
5. Verify health check:
   ```bash
   curl https://<your-backend>.onrender.com/health
   ```
   Expected: `status: "ok"`, `postgres.ok: true`, `mongodb.ok: true`, `chromadb.ok: true`, `public_demo_mode: true`, `llm_mode: "mock"`.

---

## Step 3: Deploy Frontend (Cloudflare Pages)

### Option A: Git integration (recommended for auto-deploys)
- Build command: `npm --prefix frontend install && npm --prefix frontend run build`
- Build output directory: `frontend/dist`
- Environment variable: `VITE_API_BASE_URL=https://<your-backend>.onrender.com`

### Option B: Direct upload with Wrangler CLI
```powershell
$env:VITE_API_BASE_URL="https://<your-backend>.onrender.com"
npm --prefix frontend run build
wrangler pages deploy frontend/dist --project-name serviceflow-ai
```
SPA routing (`_redirects`) and security headers (`_headers`) are automatically copied from `frontend/public/`.

---

## Public Demo Security Guarantees (`PUBLIC_DEMO_MODE=true`)

- **Protected admin endpoints:** `POST /admin/seed`, `POST /admin/outbox/flush`, and `POST /tests/{case_id}/run` require `X-Admin-Key: <ADMIN_API_KEY>` (constant-time comparison). Fails closed with `503` if unset or `403` on invalid key.
- **Anonymous LLM safety:** Visitors run in deterministic `mock` mode by default. Live Gemini calls require a valid `X-Demo-Live-Key` and are capped by `DAILY_LIVE_LLM_CAP` (default `50`/day).
- **Rate limiting:** Sliding-window per-IP limit (`RATE_LIMIT_PER_MINUTE=30`) on mutation and RAG query routes returns `429 Too Many Requests`.
- **Sanitized health checks:** Internal database connection exceptions are suppressed in `/health` when `PUBLIC_DEMO_MODE=true`.

---

## Post-Deployment Verification Checklist

- [ ] `GET /health` returns HTTP 200 with all three services `ok: true`
- [ ] `POST /admin/seed?reset=true` without `X-Admin-Key` returns HTTP `403` (or `503`)
- [ ] Overview, Call Simulator, Schedule & Waitlist, Human Review, Test Lab, and RAG & Logs pages all load without console/CORS errors
- [ ] Start a simulated call, press `1`, submit Hindi text, and confirm `llm_mode: "mock"` for anonymous visitors
- [ ] Confirm `VITE_*` contains zero database or API secrets

---

## Rollback Instructions

- **Cloudflare Pages:** Open **Pages → serviceflow-ai → Deployments**, pick the previous verified deployment, and click **Rollback to this deployment**.
- **Render Backend:** Open **serviceflow-ai-api → Events / Deploys**, select the prior healthy deploy, and click **Rollback**.
- **Database:** Avoid destructive rollbacks on live data; Alembic supports `python -m alembic -c backend/alembic.ini downgrade -1` for schema rollbacks if needed.
