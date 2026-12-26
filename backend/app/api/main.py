from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from backend.app.api.security import check_rate_limit, require_admin, resolve_request_llm_mode
from backend.app.api.test_lab import VALIDATION_SCENARIOS, run_validation_scenario
from backend.app.voice.routes import router as voice_router
from backend.app.config import get_settings
from backend.app.database.models import (
    CallResponse,
    Customer,
    FinalSchedule,
    GraphRun,
    HandoffCase,
    OutboxEvent,
    Technician,
    TechnicianSlot,
    Visit,
    WaitingList,
)
from backend.app.database.mongo import mongo_store
from backend.app.database.postgres import check_postgres_health, get_db
from backend.app.database.seed import seed_database
from backend.app.graph.runner import run_service
from backend.app.rag.knowledge_base import knowledge_base
from backend.app.schemas.domain import (
    KnowledgeQueryRequest,
    ResolveHandoffRequest,
    ResumeRunRequest,
    StartRunRequest,
    SubmitResponseRequest,
    WaitlistRespondRequest,
)
from backend.app.services.outbox import flush_outbox
from backend.app.services.scheduling import (
    ACTIVE_SCHEDULE_STATUSES,
    accept_waitlist_offer,
    atomic_reschedule_visit,
    get_tomorrow_schedule_rows,
)

settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Ensure ChromaDB FAQ collection is initialized cleanly even on ephemeral container storage.
    try:
        knowledge_base.ingest()
    except Exception:
        pass
    yield


app = FastAPI(
    title="ServiceFlow AI API",
    description=(
        "Intelligent service operations, orchestrated by AI. Multi-agent appointment confirmation "
        "and scheduling platform built with LangGraph, LangChain, ChromaDB RAG, PostgreSQL, MongoDB, "
        "and LangSmith. Uses synthetic demonstration data only."
    ),
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs" if settings.enable_api_docs else None,
    redoc_url="/redoc" if settings.enable_api_docs else None,
)

app.include_router(voice_router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Idempotency-Key", "X-Admin-Key", "X-Demo-Live-Key", "X-Demo-Session"],
)


@app.middleware("http")
async def security_headers_middleware(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


@app.exception_handler(ValueError)
async def value_error_handler(_request, exc: ValueError):
    return JSONResponse(status_code=422, content={"detail": str(exc)})


@app.exception_handler(IntegrityError)
async def integrity_error_handler(_request, _exc: IntegrityError):
    return JSONResponse(
        status_code=409,
        content={"detail": "Database constraint conflict detected (duplicate booking or event)."},
    )


@app.exception_handler(Exception)
async def generic_error_handler(_request, _exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error. Check server logs for details."},
    )


@app.get("/health", tags=["system"])
def health():
    pg_ok, pg_msg = check_postgres_health()
    mongo_ok, mongo_msg = mongo_store.health()
    try:
        faq_count = len(knowledge_base.list_documents())
        rag_ok = faq_count > 0
    except Exception:
        faq_count = 0
        rag_ok = False
    return {
        "status": "ok" if pg_ok else "degraded",
        "simulation_mode": True,
        "public_demo_mode": settings.public_demo_mode,
        "llm_mode": "mock" if settings.public_demo_mode else settings.effective_llm_mode,
        "gemini_model": (
            settings.gemini_model
            if (settings.effective_llm_mode == "live" and not settings.public_demo_mode)
            else "mock (live via X-Demo-Live-Key)" if settings.public_demo_mode else "mock"
        ),
        "langsmith_enabled": bool(settings.langsmith_tracing and settings.langsmith_api_key.strip()),
        "visit_date": settings.get_visit_date().isoformat(),
        "timezone": settings.app_timezone,
        "services": {
            "postgres": {
                "ok": pg_ok,
                "detail": "connected" if pg_ok else ("unavailable" if settings.public_demo_mode else pg_msg),
            },
            "mongodb": {
                "ok": mongo_ok,
                "detail": "connected" if mongo_ok else ("unavailable" if settings.public_demo_mode else mongo_msg),
            },
            "chromadb": {"ok": rag_ok, "faq_entries": faq_count, "embedding_mode": settings.embedding_mode},
        },
    }


@app.get("/overview", tags=["dashboard"])
def overview(db: Session = Depends(get_db)):
    visit_date = settings.get_visit_date()
    total_visits = db.scalar(select(func.count(Visit.id)).where(Visit.visit_date == visit_date)) or 0
    status_rows = db.execute(
        select(Visit.status, func.count(Visit.id))
        .where(Visit.visit_date == visit_date)
        .group_by(Visit.status)
    ).all()
    by_status = {row[0]: row[1] for row in status_rows}
    tech_count = db.scalar(select(func.count(Technician.id)).where(Technician.active.is_(True))) or 0
    waitlist_count = db.scalar(
        select(func.count(WaitingList.id)).where(WaitingList.status.in_(("waiting", "offered")))
    ) or 0
    open_handoffs = db.scalar(
        select(func.count(HandoffCase.id)).where(HandoffCase.status == "open")
    ) or 0
    opted_out = db.scalar(
        select(func.count(Customer.id)).where(Customer.do_not_call.is_(True))
    ) or 0
    pending_outbox = db.scalar(
        select(func.count(OutboxEvent.id)).where(OutboxEvent.delivery_status != "delivered")
    ) or 0
    open_slots = (
        db.scalar(
            select(func.count(TechnicianSlot.id)).where(
                TechnicianSlot.visit_date == visit_date,
                ~TechnicianSlot.id.in_(
                    select(FinalSchedule.slot_id).where(FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES))
                ),
            )
        )
        or 0
    )
    return {
        "visit_date": visit_date.isoformat(),
        "total_visits": total_visits,
        "by_status": by_status,
        "technicians": tech_count,
        "open_slots": open_slots,
        "waitlist_active": waitlist_count,
        "open_handoffs": open_handoffs,
        "opted_out_customers": opted_out,
        "pending_outbox_events": pending_outbox,
        "llm_mode": settings.effective_llm_mode,
    }


@app.post("/admin/seed", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_seed(reset: bool = False, db: Session = Depends(get_db)):
    return seed_database(db, visit_date=settings.get_visit_date(), reset=reset)


@app.post("/admin/outbox/flush", tags=["admin"], dependencies=[Depends(require_admin)])
def admin_flush_outbox(db: Session = Depends(get_db)):
    return flush_outbox(db, store=mongo_store)


@app.get("/customers", tags=["entities"])
def list_customers(db: Session = Depends(get_db)):
    rows = db.scalars(select(Customer).order_by(Customer.id.asc())).all()
    return [
        {
            "id": c.id,
            "name": c.name,
            "phone": c.phone,
            "language": c.language,
            "address": c.address,
            "landmark": c.landmark,
            "do_not_call": c.do_not_call,
            "opted_out_at": c.opted_out_at.isoformat() if c.opted_out_at else None,
        }
        for c in rows
    ]


@app.get("/visits", tags=["entities"])
def list_visits(db: Session = Depends(get_db)):
    visits = db.scalars(
        select(Visit)
        .options(
            joinedload(Visit.customer),
            joinedload(Visit.schedule_entries)
            .joinedload(FinalSchedule.slot)
            .joinedload(TechnicianSlot.technician),
        )
        .order_by(Visit.id.asc())
    ).unique().all()
    items = []
    for v in visits:
        active = next((e for e in v.schedule_entries if e.status in ACTIVE_SCHEDULE_STATUSES), None)
        items.append(
            {
                "id": v.id,
                "customer_id": v.customer_id,
                "customer_name": v.customer.name,
                "language": v.customer.language,
                "do_not_call": v.customer.do_not_call,
                "appliance": v.appliance,
                "problem_summary": v.problem_summary,
                "landmark": v.landmark,
                "visit_date": v.visit_date.isoformat(),
                "status": v.status,
                "retry_count": v.retry_count,
                "slot": (
                    {
                        "slot_id": active.slot.id,
                        "technician": active.slot.technician.name,
                        "start_time": active.slot.start_time.strftime("%H:%M"),
                        "end_time": active.slot.end_time.strftime("%H:%M"),
                        "schedule_status": active.status,
                        "reason": active.decision_reason,
                    }
                    if active
                    else None
                ),
            }
        )
    return items


@app.get("/technicians", tags=["entities"])
def list_technicians(db: Session = Depends(get_db)):
    techs = db.scalars(select(Technician).order_by(Technician.id.asc())).all()
    return [
        {
            "id": t.id,
            "name": t.name,
            "skills": t.skills,
            "active": t.active,
        }
        for t in techs
    ]


@app.get("/schedule", tags=["schedule"])
def get_schedule(visit_date: str | None = Query(default=None), db: Session = Depends(get_db)):
    from datetime import date as dt_date

    target = dt_date.fromisoformat(visit_date) if visit_date else settings.get_visit_date()
    rows = get_tomorrow_schedule_rows(db, visit_date=target)

    # Also return all slots so dashboard can visualize open vs booked windows clearly
    all_slots = db.scalars(
        select(TechnicianSlot)
        .options(joinedload(TechnicianSlot.technician))
        .where(TechnicianSlot.visit_date == target)
        .order_by(TechnicianSlot.technician_id.asc(), TechnicianSlot.start_time.asc())
    ).all()
    booked_by_slot = {r["slot_id"]: r for r in rows}
    slot_grid = [
        {
            "slot_id": s.id,
            "technician_id": s.technician_id,
            "technician": s.technician.name,
            "skills": s.technician.skills,
            "visit_date": s.visit_date.isoformat(),
            "start_time": s.start_time.strftime("%H:%M"),
            "end_time": s.end_time.strftime("%H:%M"),
            "occupied": s.id in booked_by_slot,
            "booking": booked_by_slot.get(s.id),
        }
        for s in all_slots
    ]
    return {"visit_date": target.isoformat(), "schedule": rows, "slots": slot_grid}


@app.get("/waitlist", tags=["waitlist"])
def list_waitlist(db: Session = Depends(get_db)):
    rows = db.scalars(
        select(WaitingList)
        .options(joinedload(WaitingList.customer))
        .order_by(WaitingList.priority.asc(), WaitingList.created_at.asc())
    ).all()
    return [
        {
            "id": w.id,
            "customer_id": w.customer_id,
            "customer_name": w.customer.name,
            "appliance": w.appliance,
            "priority": w.priority,
            "preferred_slot": w.preferred_slot,
            "offered_slot_id": w.offered_slot_id,
            "status": w.status,
            "created_at": w.created_at.isoformat(),
        }
        for w in rows
    ]


@app.post("/waitlist/{waitlist_id}/respond", tags=["waitlist"], dependencies=[Depends(check_rate_limit)])
def respond_waitlist(waitlist_id: int, body: WaitlistRespondRequest, db: Session = Depends(get_db)):
    try:
        res = accept_waitlist_offer(db, waitlist_id=waitlist_id, accepted=body.accepted)
        db.commit()
        return res.model_dump(mode="json")
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail=str(exc))


@app.get("/handoffs", tags=["handoffs"])
def list_handoffs(status: str | None = Query(default=None), db: Session = Depends(get_db)):
    stmt = (
        select(HandoffCase)
        .options(joinedload(HandoffCase.visit).joinedload(Visit.customer))
        .order_by(HandoffCase.created_at.desc())
    )
    if status:
        stmt = stmt.where(HandoffCase.status == status)
    cases = db.scalars(stmt).all()
    return [
        {
            "id": c.id,
            "visit_id": c.visit_id,
            "customer_name": c.visit.customer.name if c.visit and c.visit.customer else None,
            "appliance": c.visit.appliance if c.visit else None,
            "run_id": c.run_id,
            "reason": c.reason,
            "priority": c.priority,
            "status": c.status,
            "resolution_note": c.resolution_note,
            "created_at": c.created_at.isoformat(),
            "resolved_at": c.resolved_at.isoformat() if c.resolved_at else None,
        }
        for c in cases
    ]


@app.post("/handoffs/{handoff_id}/resolve", tags=["handoffs"], dependencies=[Depends(check_rate_limit)])
def resolve_handoff(handoff_id: int, body: ResolveHandoffRequest, db: Session = Depends(get_db)):
    case = db.get(HandoffCase, handoff_id)
    if case is None:
        raise HTTPException(status_code=404, detail=f"Handoff case {handoff_id} not found")
    if case.status == "resolved":
        raise HTTPException(status_code=409, detail="Handoff case is already resolved")

    if body.action == "rescheduled" and body.new_slot_id is not None:
        res = atomic_reschedule_visit(
            db,
            visit_id=case.visit_id,
            target_slot_id=body.new_slot_id,
            reason=f"Operator resolution: {body.resolution_note}",
        )
        if res.decision.value != "RESCHEDULE_VISIT":
            raise HTTPException(status_code=409, detail=res.reason)
    elif body.action == "cancelled":
        from backend.app.services.scheduling import cancel_visit

        cancel_visit(db, visit_id=case.visit_id, reason=f"Operator resolution: {body.resolution_note}")
    elif body.action == "confirmed":
        from backend.app.services.scheduling import confirm_visit

        confirm_visit(db, visit_id=case.visit_id, reason=f"Operator resolution: {body.resolution_note}")

    case.status = "resolved"
    case.resolution_note = body.resolution_note
    case.resolved_at = datetime.now(timezone.utc)
    db.commit()
    return {
        "id": case.id,
        "status": case.status,
        "resolution_note": case.resolution_note,
        "resolved_at": case.resolved_at.isoformat(),
    }


@app.post("/runs", tags=["runs"], dependencies=[Depends(check_rate_limit)])
def start_run(
    body: StartRunRequest,
    db: Session = Depends(get_db),
    llm_mode: str = Depends(resolve_request_llm_mode),
):
    try:
        return run_service.start_run(
            db, visit_id=body.visit_id, event_id=body.event_id, llm_mode_override=llm_mode
        ).model_dump(mode="json")
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/runs", tags=["runs"])
def list_runs(limit: int = Query(default=25, ge=1, le=100), db: Session = Depends(get_db)):
    runs = db.scalars(select(GraphRun).order_by(GraphRun.updated_at.desc()).limit(limit)).all()
    return [
        {
            "run_id": r.run_id,
            "thread_id": r.thread_id,
            "visit_id": r.visit_id,
            "customer_id": r.customer_id,
            "status": r.status,
            "current_node": r.current_node,
            "trace_id": r.trace_id,
            "trace_url": r.trace_url,
            "updated_at": r.updated_at.isoformat(),
        }
        for r in runs
    ]


@app.get("/runs/{run_id}", tags=["runs"])
def get_run(run_id: str, db: Session = Depends(get_db)):
    try:
        return run_service.get_run(db, run_id).model_dump(mode="json")
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/runs/{run_id}/responses", tags=["runs"], dependencies=[Depends(check_rate_limit)])
def submit_response(
    run_id: str,
    body: SubmitResponseRequest,
    db: Session = Depends(get_db),
    llm_mode: str = Depends(resolve_request_llm_mode),
):
    try:
        return run_service.submit_response(
            db,
            run_id=run_id,
            event_id=body.event_id,
            input_type=body.input_type,
            value=body.value,
            slot_id=body.slot_id,
            llm_mode_override=llm_mode,
        ).model_dump(mode="json")
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/runs/{run_id}/resume", tags=["runs"], dependencies=[Depends(check_rate_limit)])
def resume_run(run_id: str, body: ResumeRunRequest, db: Session = Depends(get_db)):
    try:
        return run_service.resume_run(db, run_id, note=body.note).model_dump(mode="json")
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/runs/{run_id}/logs", tags=["logs"])
def get_run_logs(run_id: str, db: Session = Depends(get_db)):
    call_rows = db.scalars(
        select(CallResponse).where(CallResponse.run_id == run_id).order_by(CallResponse.created_at.asc())
    ).all()
    pg_responses = [
        {
            "event_id": r.event_id,
            "attempt": r.attempt,
            "input_type": r.input_type,
            "response": r.response,
            "outcome": r.outcome,
            "created_at": r.created_at.isoformat(),
        }
        for r in call_rows
    ]
    mongo_ok, mongo_msg = mongo_store.health()
    mongo_logs = mongo_store.find_run_logs(run_id) if mongo_ok else {}
    return {
        "run_id": run_id,
        "postgres_call_responses": pg_responses,
        "mongodb_available": mongo_ok,
        "mongodb_error": None if mongo_ok else mongo_msg,
        "mongodb_logs": mongo_logs,
    }


@app.get("/logs/decisions", tags=["logs"])
def get_decision_logs(human_handoff_only: bool = False, limit: int = Query(default=50, ge=1, le=200)):
    ok, msg = mongo_store.health()
    if not ok:
        return {"mongodb_available": False, "error": msg, "decisions": []}
    docs = (
        mongo_store.find_human_handoffs(limit=limit)
        if human_handoff_only
        else mongo_store.find_recent_decisions(limit=limit)
    )
    return {"mongodb_available": True, "decisions": docs}


@app.get("/knowledge", tags=["knowledge"])
def list_knowledge():
    return {
        "mock_prices_disclaimer": "All prices in data/faq.md are fictional demonstration prices only.",
        "embedding_mode": settings.embedding_mode,
        "documents": knowledge_base.list_documents(),
    }


@app.post("/knowledge/query", tags=["knowledge"], dependencies=[Depends(check_rate_limit)])
def query_knowledge(body: KnowledgeQueryRequest):
    return knowledge_base.answer_query(body.query, top_k=body.top_k).model_dump(mode="json")


@app.get("/tests/cases", tags=["test-lab"])
def list_validation_scenarios():
    return VALIDATION_SCENARIOS


@app.post("/tests/{case_id}/run", tags=["test-lab"], dependencies=[Depends(require_admin)])
def run_test_case(case_id: int):
    try:
        return run_validation_scenario(case_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
