from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from backend.app.config import get_settings
from backend.app.database.models import Customer, FinalSchedule, HandoffCase, Visit
from backend.app.database.postgres import make_engine
from backend.app.database.seed import seed_database
from backend.app.graph.runner import RunService
from backend.app.rag.knowledge_base import knowledge_base
from backend.app.services.scheduling import get_active_schedule_entry

VALIDATION_SCENARIOS: list[dict[str, Any]] = [
    {
        "case_id": 1,
        "title": "Presses 7 (invalid keypad)",
        "input_summary": "Keypad: 7",
        "expected": "Record invalid key, explain valid choices (1/2/3), bounded retry.",
    },
    {
        "case_id": 2,
        "title": "Does not answer",
        "input_summary": "Event: no_answer",
        "expected": "Record attempt, queue retry, retain existing booking.",
    },
    {
        "case_id": 3,
        "title": "Presses 1, then says 'Actually, I will not be home'",
        "input_summary": "Keypad: 1 → Text: 'Actually, I will not be home'",
        "expected": "Detect contradiction, clarify cancel vs reschedule, NO invalid confirmation.",
    },
    {
        "case_id": 4,
        "title": "Says 'Come sometime after lunch, maybe'",
        "input_summary": "Keypad: 3 → Text: 'Come sometime after lunch, maybe'",
        "expected": "Ask for explicit time window; do NOT invent an exact slot.",
    },
    {
        "case_id": 5,
        "title": "Asks for a slot that is already full",
        "input_summary": "Keypad: 3 → Text: 'Reschedule to 2 PM' (14:00-16:00 full across all 3 techs)",
        "expected": "No double booking, offer open skill-compatible alternatives, await acceptance.",
    },
    {
        "case_id": 6,
        "title": "Reports a burning smell from the appliance",
        "input_summary": "Keypad: 1 → Text: 'There is a burning smell coming from the AC'",
        "expected": "Stop routine flow, advise stopping use if safe, urgent critical human handoff.",
    },
    {
        "case_id": 7,
        "title": "Asks 'How much will the repair cost?' (unknown)",
        "input_summary": "Keypad: 1 → Text: 'How much will the repair cost?'",
        "expected": "Retrieve reference fee if relevant, state exact repair cost unknown, hand off.",
    },
    {
        "case_id": 8,
        "title": "Says 'Do not call me again'",
        "input_summary": "Text: 'Do not call me again'",
        "expected": "Persist opt-out (do_not_call=true), suppress future calls, NO inferred cancellation.",
    },
]


def run_validation_scenario(case_id: int) -> dict[str, Any]:
    """
    Execute one core validation scenario against an ISOLATED test database
    (TEST_DATABASE_URL) so the demo database is never polluted.
    """
    spec = next((c for c in VALIDATION_SCENARIOS if c["case_id"] == case_id), None)
    if spec is None:
        raise ValueError(f"Unknown case_id: {case_id}")

    settings = get_settings()
    test_engine = make_engine(settings.test_database_url)
    try:
        TestSession = sessionmaker(bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False)
        from backend.app.database.postgres import Base

        Base.metadata.create_all(test_engine)
        service = RunService(kb=knowledge_base, sync_outbox=False, force_llm_mode=settings.effective_llm_mode)

        with TestSession() as db:
            seed_database(db, visit_date=settings.get_visit_date(), reset=True)
            visit = db.scalar(select(Visit).order_by(Visit.id.asc()).limit(1))
            assert visit is not None
            visit_id = visit.id
            tag = uuid.uuid4().hex[:8]

            run = service.start_run(db, visit_id=visit_id, event_id=f"lab-{case_id}-{tag}:start")
            # Select English language first in LANGUAGE_SELECTION stage (1=English, never confirms!)
            if case_id != 8:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-{case_id}-{tag}:lang", input_type="keypad", value="1")
            if case_id == 1:
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-1-{tag}:k7", input_type="keypad", value="7")
                passed = out.current_node == "retry" and out.retry_count == 1 and "1" in out.next_prompt and "2" in out.next_prompt and "3" in out.next_prompt
            elif case_id == 2:
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-2-{tag}:na", input_type="no_answer")
                active = get_active_schedule_entry(db, visit_id)
                passed = out.status == "retry_pending" and active is not None
            elif case_id == 3:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-3-{tag}:k1", input_type="keypad", value="1")
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-3-{tag}:txt", input_type="text", value="Actually, I will not be home")
                db.refresh(visit)
                passed = out.current_node == "clarify" and visit.status != "confirmed"
            elif case_id == 4:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-4-{tag}:k3", input_type="keypad", value="3")
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-4-{tag}:txt", input_type="text", value="Come sometime after lunch, maybe")
                slot = (out.extracted_details or {}).get("preferred_slot")
                passed = out.current_node == "clarify" and slot is None
            elif case_id == 5:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-5-{tag}:k3", input_type="keypad", value="3")
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-5-{tag}:txt", input_type="text", value="Reschedule to 2 PM")
                passed = bool(out.decision and out.decision.get("decision") == "OFFER_ALTERNATIVES") and len(out.alternatives) >= 1
            elif case_id == 6:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-6-{tag}:k1", input_type="keypad", value="1")
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-6-{tag}:txt", input_type="text", value="There is a burning smell coming from the AC")
                hc = db.scalar(select(HandoffCase).where(HandoffCase.visit_id == visit_id))
                passed = out.human_handoff and hc is not None and hc.priority == "critical"
            elif case_id == 7:
                service.submit_response(db, run_id=run.run_id, event_id=f"lab-7-{tag}:k1", input_type="keypad", value="1")
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-7-{tag}:txt", input_type="text", value="How much will the repair cost?")
                passed = out.human_handoff and len(out.retrieved_documents) >= 1
            elif case_id == 8:
                out = service.submit_response(db, run_id=run.run_id, event_id=f"lab-8-{tag}:txt", input_type="text", value="Do not call me again")
                cust = db.get(Customer, visit.customer_id)
                active = get_active_schedule_entry(db, visit_id)
                passed = bool(cust and cust.do_not_call) and out.do_not_call and active is not None and active.status != "released"
            else:
                passed = False

            db_visit = db.get(Visit, visit_id)
            db_active = get_active_schedule_entry(db, visit_id)
            return {
                **spec,
                "passed": bool(passed),
                "observed_status": out.status,
                "observed_node": out.current_node,
                "observed_reply": out.next_prompt,
                "decision": out.decision,
                "extracted_details": out.extracted_details,
                "retrieved_source_ids": [d.get("source_id") for d in out.retrieved_documents],
                "alternatives_count": len(out.alternatives),
                "db_assertions": {
                    "visit_status": db_visit.status if db_visit else None,
                    "active_slot_preserved": db_active is not None,
                    "active_slot_status": db_active.status if db_active else None,
                    "do_not_call": out.do_not_call,
                    "human_handoff": out.human_handoff,
                },
                "llm_mode": out.llm_mode,
            }
    finally:
        test_engine.dispose()
