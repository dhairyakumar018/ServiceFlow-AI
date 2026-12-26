from __future__ import annotations

from sqlalchemy import select

from backend.app.database.models import CallResponse, Customer, HandoffCase, Visit
from backend.app.graph.runner import RunService
from backend.app.services.scheduling import get_active_schedule_entry


def _first_visit(db) -> Visit:
    visit = db.scalar(select(Visit).order_by(Visit.id.asc()).limit(1))
    assert visit is not None
    return visit


def test_case_1_presses_7_invalid_key(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c1:start")
    assert start.ivr_state == "LANGUAGE_SELECTION"
    assert "English" in start.next_prompt and "हिंदी" in start.next_prompt
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c1:lang", input_type="keypad", value="1")

    res = svc.submit_response(pg_session, run_id=start.run_id, event_id="c1:k7", input_type="keypad", value="7")
    assert res.current_node == "retry"
    assert res.retry_count == 1
    assert res.status == "awaiting_input"
    assert "1" in res.next_prompt and "2" in res.next_prompt and "3" in res.next_prompt

    logged = pg_session.scalar(select(CallResponse).where(CallResponse.event_id == "c1:k7"))
    assert logged is not None and logged.response == "7" and logged.outcome == "invalid_key"

    # Bounded retry check: repeated invalid keys escalate to human
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c1:k8", input_type="keypad", value="8")
    res3 = svc.submit_response(pg_session, run_id=start.run_id, event_id="c1:k9", input_type="keypad", value="9")
    assert res3.human_handoff is True
    assert res3.status == "handoff_pending"


def test_case_2_no_answer_retains_booking_and_queues_retry(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c2:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c2:lang", input_type="keypad", value="1")
    res = svc.submit_response(pg_session, run_id=start.run_id, event_id="c2:na1", input_type="no_answer")

    assert res.status == "retry_pending"
    assert res.retry_count == 1
    active = get_active_schedule_entry(pg_session, visit.id)
    assert active is not None, "Booking MUST be retained on no answer"
    pg_session.refresh(visit)
    assert visit.status == "retry_pending"
    logged = pg_session.scalar(select(CallResponse).where(CallResponse.event_id == "c2:na1"))
    assert logged is not None and logged.outcome == "no_answer"


def test_case_3_contradiction_after_press_1(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c3:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c3:lang", input_type="keypad", value="1")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c3:k1", input_type="keypad", value="1")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c3:txt",
        input_type="text",
        value="Actually, I will not be home",
    )
    assert res.current_node == "clarify"
    assert "cancel" in res.next_prompt.lower() and "reschedule" in res.next_prompt.lower()
    pg_session.refresh(visit)
    assert visit.status != "confirmed", "Must NOT confirm booking when customer contradicts availability"
    active = get_active_schedule_entry(pg_session, visit.id)
    assert active is not None and active.status == "reserved"


def test_case_4_vague_time_requests_explicit_window(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c4:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c4:lang", input_type="keypad", value="1")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c4:k3", input_type="keypad", value="3")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c4:txt",
        input_type="text",
        value="Come sometime after lunch, maybe",
    )
    assert res.current_node == "clarify"
    assert res.extracted_details is not None
    assert res.extracted_details["preferred_slot"] is None, "Must NOT invent an exact slot"
    assert res.extracted_details["requires_clarification"] is True


def test_case_5_full_slot_offers_alternatives_no_double_booking(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    # Visit 1 is AC with Rajesh Verma 09:00-11:00; 14:00-16:00 is FULL across all 3 technicians
    visit = _first_visit(pg_session)
    orig_active = get_active_schedule_entry(pg_session, visit.id)
    assert orig_active is not None
    orig_slot_id = orig_active.slot_id

    start = svc.start_run(pg_session, visit.id, event_id="c5:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c5:lang", input_type="keypad", value="1")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c5:k3", input_type="keypad", value="3")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c5:txt",
        input_type="text",
        value="Reschedule to 2 PM",
    )
    assert res.decision is not None
    assert res.decision["decision"] == "OFFER_ALTERNATIVES"
    assert len(res.alternatives) >= 1
    assert all(a["technician_name"] == "Vikram Nair" for a in res.alternatives)  # Only Vikram is AC-skilled & open at 16:00

    # Original booking preserved until customer accepts!
    still_active = get_active_schedule_entry(pg_session, visit.id)
    assert still_active is not None and still_active.slot_id == orig_slot_id

    # Now customer accepts offered alternative -> atomic reschedule succeeds!
    chosen_slot_id = res.alternatives[0]["slot_id"]
    acc = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c5:acc",
        input_type="accept_slot",
        slot_id=chosen_slot_id,
    )
    assert acc.decision["decision"] == "RESCHEDULE_VISIT"
    new_active = get_active_schedule_entry(pg_session, visit.id)
    assert new_active is not None and new_active.slot_id == chosen_slot_id


def test_case_6_burning_smell_urgent_safety_handoff(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c6:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c6:lang", input_type="keypad", value="1")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c6:k1", input_type="keypad", value="1")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c6:txt",
        input_type="text",
        value="There is a burning smell coming from the AC",
    )
    assert res.human_handoff is True
    assert res.current_node == "handoff"
    assert "safe" in res.next_prompt.lower() and "stop using" in res.next_prompt.lower()
    hc = pg_session.scalar(select(HandoffCase).where(HandoffCase.visit_id == visit.id))
    assert hc is not None and hc.priority == "critical"

    # Verify MongoDB authoritative handoff query
    handoffs = clean_mongo.find_human_handoffs()
    assert len(handoffs) >= 1
    assert any(h["visit_id"] == visit.id and h["human_handoff"] is True for h in handoffs)


def test_case_7_unknown_repair_cost_rag_and_handoff(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c7:start")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c7:lang", input_type="keypad", value="1")
    svc.submit_response(pg_session, run_id=start.run_id, event_id="c7:k1", input_type="keypad", value="1")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c7:txt",
        input_type="text",
        value="How much will the repair cost?",
    )
    assert res.human_handoff is True
    assert res.current_node == "handoff"
    assert len(res.retrieved_documents) >= 1
    assert "cannot give an exact final repair cost" in res.next_prompt.lower()
    assert "299" in res.next_prompt  # reference inspection fee distinguished from quote
    hc = pg_session.scalar(select(HandoffCase).where(HandoffCase.visit_id == visit.id))
    assert hc is not None


def test_case_8_opt_out_persisted_without_cancellation(pg_session, clean_mongo, temp_kb):
    svc = RunService(kb=temp_kb, mongo=clean_mongo, force_llm_mode="mock")
    visit = _first_visit(pg_session)

    start = svc.start_run(pg_session, visit.id, event_id="c8:start")
    res = svc.submit_response(
        pg_session,
        run_id=start.run_id,
        event_id="c8:txt",
        input_type="text",
        value="Do not call me again",
    )
    assert res.do_not_call is True
    assert res.status == "opted_out"

    customer = pg_session.get(Customer, visit.customer_id)
    assert customer is not None and customer.do_not_call is True

    # Opt-out MUST NOT imply cancellation!
    active = get_active_schedule_entry(pg_session, visit.id)
    assert active is not None and active.status == "reserved"

    # Subsequent outbound call attempt MUST be suppressed immediately
    start2 = svc.start_run(pg_session, visit.id, event_id="c8:start2")
    assert start2.status == "opted_out"
    assert "suppressed" in start2.next_prompt.lower()
