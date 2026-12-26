from __future__ import annotations

from sqlalchemy import select

from backend.app.database.models import Visit
from backend.app.graph.runner import RunService
from backend.app.services.scheduling import get_active_schedule_entry


def _first_visit(db) -> Visit:
    v = db.scalar(select(Visit).order_by(Visit.id.asc()).limit(1))
    assert v is not None
    return v


def test_language_selection_key_1_does_not_confirm_appointment(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="ivr1:start")
    assert start.ivr_state == "LANGUAGE_SELECTION"
    assert start.selected_language is None

    lang = svc.submit_response(pg_session, run_id=start.run_id, event_id="ivr1:l1", input_type="keypad", value="1")
    assert lang.ivr_state == "APPOINTMENT_SELECTION"
    assert lang.selected_language == "en"
    assert "Press 1 to confirm" in lang.next_prompt

    # Visit MUST NOT be confirmed by pressing 1 during language selection!
    pg_session.refresh(visit)
    assert visit.status == "scheduled"
    active = get_active_schedule_entry(pg_session, visit.id)
    assert active is not None and active.status == "reserved"


def test_language_selection_key_2_selects_hindi_without_cancelling(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="ivr2:start")
    lang = svc.submit_response(pg_session, run_id=start.run_id, event_id="ivr2:l2", input_type="keypad", value="2")
    assert lang.ivr_state == "APPOINTMENT_SELECTION"
    assert lang.selected_language == "hi"
    assert "धन्यवाद" in lang.next_prompt

    # Visit MUST NOT be cancelled by pressing 2 during language selection!
    pg_session.refresh(visit)
    assert visit.status == "scheduled"
    active = get_active_schedule_entry(pg_session, visit.id)
    assert active is not None and active.status == "reserved"


def test_spoken_language_selection_english_and_hindi(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    r_en = svc.start_run(pg_session, visit.id, event_id="ivrs1:start")
    out_en = svc.submit_response(pg_session, run_id=r_en.run_id, event_id="ivrs1:txt", input_type="text", value="English")
    assert out_en.selected_language == "en"
    assert out_en.ivr_state == "APPOINTMENT_SELECTION"

    r_hi = svc.start_run(pg_session, visit.id, event_id="ivrs2:start")
    out_hi = svc.submit_response(pg_session, run_id=r_hi.run_id, event_id="ivrs2:txt", input_type="text", value="हिंदी")
    assert out_hi.selected_language == "hi"
    assert out_hi.ivr_state == "APPOINTMENT_SELECTION"


def test_invalid_language_selection_retries_then_escalates(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    r = svc.start_run(pg_session, visit.id, event_id="ivri:start")
    r1 = svc.submit_response(pg_session, run_id=r.run_id, event_id="ivri:1", input_type="keypad", value="9")
    assert r1.ivr_state == "LANGUAGE_SELECTION"
    assert r1.selected_language is None
    assert "English" in r1.next_prompt and "हिंदी" in r1.next_prompt

    svc.submit_response(pg_session, run_id=r.run_id, event_id="ivri:2", input_type="keypad", value="8")
    r3 = svc.submit_response(pg_session, run_id=r.run_id, event_id="ivri:3", input_type="keypad", value="7")
    assert r3.human_handoff is True
    assert r3.ivr_state == "ENDED"


def test_multi_turn_detail_collection_asks_landmark_after_problem(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    r = svc.start_run(pg_session, visit.id, event_id="mt:start")
    svc.submit_response(pg_session, run_id=r.run_id, event_id="mt:lang", input_type="keypad", value="1")
    k1 = svc.submit_response(pg_session, run_id=r.run_id, event_id="mt:k1", input_type="keypad", value="1")
    assert k1.ivr_state == "DETAIL_COLLECTION"

    # Turn 1: problem only -> asks landmark naturally
    t1 = svc.submit_response(pg_session, run_id=r.run_id, event_id="mt:prob", input_type="text", value="My AC is not cooling")
    assert t1.ivr_state == "DETAIL_COLLECTION"
    assert "landmark" in t1.next_prompt.lower()

    # Turn 2: landmark -> completes confirmation with both fields preserved!
    t2 = svc.submit_response(pg_session, run_id=r.run_id, event_id="mt:land", input_type="text", value="Near Metro Gate 2")
    assert t2.status == "completed"
    assert t2.decision["decision"] == "CONFIRM_VISIT"
    pg_session.refresh(visit)
    assert visit.status == "confirmed"
    assert visit.problem_summary is not None
    assert "metro" in (visit.landmark or "").lower()
