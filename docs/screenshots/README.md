# Application Screenshots

No fabricated or mock screenshots are stored in this repository.

Automated browser screenshot capture via Chrome DevTools MCP was unavailable during release preparation because Chrome remote debugging (`DevToolsActivePort`) was not enabled in the local environment.

## How to Capture Real Screenshots

1. Start PostgreSQL, MongoDB, backend (`:8000`), and frontend (`:5173`).
2. Reset demo seed data so counts show `10` visits, `3` technicians, `2` open slots, and `4` waitlisted customers:
   ```bash
   curl -X POST "http://127.0.0.1:8000/admin/seed?reset=true"
   ```
3. Open `http://127.0.0.1:5173` and capture clean PNGs (synthetic data only, no `.env` or API keys visible) saved here as:
   - `overview.png` — Overview dashboard
   - `simulator.png` — Customer call simulator (Hindi confirmation + extracted JSON + graph node)
   - `schedule.png` — Technician schedule grid & waitlist offers
   - `handoffs.png` — Human review priority queue
   - `test-lab.png` — Core validation scenarios (8 cases)
   - `rag-logs.png` — Knowledge base & MongoDB decision logs
4. Uncomment or embed the image links in `README.md` once the real PNG files are committed.
