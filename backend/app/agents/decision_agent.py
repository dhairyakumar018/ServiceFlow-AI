from __future__ import annotations

from sqlalchemy.orm import Session

from backend.app.schemas.domain import DecisionCode, DecisionResult, HandoffPriority
from backend.app.services.scheduling import (
    atomic_reschedule_visit,
    cancel_visit,
    confirm_visit,
    find_compatible_open_slots,
    find_slots_at_window,
    format_slot,
    get_active_schedule_entry,
    parse_hhmm,
    persist_opt_out,
)
from backend.app.database.models import Visit


def execute_decision(
    db: Session,
    *,
    visit_id: int,
    intent: str,
    extracted: dict | None = None,
    selected_slot_id: int | None = None,
    problem: str | None = None,
    landmark: str | None = None,
) -> DecisionResult:
    """
    Deterministic Decision Agent: maps validated intent & slot availability to safe
    transactional PostgreSQL operations, always returning a one-line reason.
    """
    visit = db.get(Visit, visit_id)
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")

    if intent == "opt_out":
        return persist_opt_out(db, visit_id=visit_id)

    if intent == "cancel":
        return cancel_visit(db, visit_id=visit_id)

    if intent == "confirm":
        # If customer confirmed AND asked for a specific time window that differs from current booking,
        # treat it as a reschedule availability check rather than blindly confirming an unavailable slot.
        pref = (extracted or {}).get("preferred_slot") or {}
        if pref.get("start") and selected_slot_id is None:
            active = get_active_schedule_entry(db, visit_id)
            req_time = parse_hhmm(pref["start"])
            if active and req_time:
                s = active.slot
                if not (s.start_time <= req_time < s.end_time):
                    return _handle_reschedule_request(
                        db,
                        visit=visit,
                        requested_start_str=pref["start"],
                        problem=problem,
                        landmark=landmark,
                    )
        return confirm_visit(
            db,
            visit_id=visit_id,
            problem=problem,
            landmark=landmark,
            reason="Customer confirmed tomorrow's visit; existing technician slot retained.",
        )

    if intent == "reschedule":
        if selected_slot_id is not None:
            return atomic_reschedule_visit(
                db,
                visit_id=visit_id,
                target_slot_id=selected_slot_id,
                problem=problem,
                landmark=landmark,
            )
        pref = (extracted or {}).get("preferred_slot") or {}
        req_start = pref.get("start")
        if req_start:
            return _handle_reschedule_request(
                db,
                visit=visit,
                requested_start_str=req_start,
                problem=problem,
                landmark=landmark,
            )
        # No time given yet -> offer compatible alternatives
        active = get_active_schedule_entry(db, visit_id)
        alternatives = find_compatible_open_slots(
            db,
            visit_date=visit.visit_date,
            appliance=visit.appliance,
            exclude_slot_id=active.slot_id if active else None,
        )
        if not alternatives:
            return DecisionResult(
                visit_id=visit.id,
                decision=DecisionCode.ESCALATE_HUMAN,
                technician_id=active.slot.technician_id if active else None,
                previous_slot=format_slot(active.slot) if active else None,
                reason="No open skill-compatible slots left tomorrow; escalated to human scheduler.",
                human_handoff=True,
                handoff_priority=HandoffPriority.normal,
            )
        return DecisionResult(
            visit_id=visit.id,
            decision=DecisionCode.OFFER_ALTERNATIVES,
            technician_id=active.slot.technician_id if active else None,
            previous_slot=format_slot(active.slot) if active else None,
            reason="Asked customer to select from open skill-compatible slots before updating booking.",
            alternatives=alternatives,
        )

    # Fallback: escalate safely
    active = get_active_schedule_entry(db, visit_id)
    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.ESCALATE_HUMAN,
        technician_id=active.slot.technician_id if active else None,
        previous_slot=format_slot(active.slot) if active else None,
        reason="Unable to resolve intent deterministically; escalated to human agent.",
        human_handoff=True,
        handoff_priority=HandoffPriority.normal,
    )


def _handle_reschedule_request(
    db: Session,
    *,
    visit: Visit,
    requested_start_str: str,
    problem: str | None = None,
    landmark: str | None = None,
) -> DecisionResult:
    active = get_active_schedule_entry(db, visit.id)
    req_time = parse_hhmm(requested_start_str)
    if req_time is None:
        return DecisionResult(
            visit_id=visit.id,
            decision=DecisionCode.REQUEST_CLARIFICATION,
            technician_id=active.slot.technician_id if active else None,
            previous_slot=format_slot(active.slot) if active else None,
            reason=f"Could not parse requested time '{requested_start_str}'; asking customer to clarify.",
        )

    all_window, open_window = find_slots_at_window(
        db,
        visit_date=visit.visit_date,
        appliance=visit.appliance,
        requested_start=req_time,
    )
    if open_window:
        # Offer exact match or atomically reschedule when customer explicitly gave a window
        chosen = open_window[0]
        return atomic_reschedule_visit(
            db,
            visit_id=visit.id,
            target_slot_id=chosen.id,
            problem=problem,
            landmark=landmark,
            reason=f"Moved atomically to requested open slot {format_slot(chosen)}.",
        )

    # Requested window is FULL (or no matching skill window) -> Case 5!
    alternatives = find_compatible_open_slots(
        db,
        visit_date=visit.visit_date,
        appliance=visit.appliance,
        preferred_start=req_time,
        exclude_slot_id=active.slot_id if active else None,
    )
    if all_window:
        reason = (
            f"Requested window around {requested_start_str} is already full; "
            f"no double booking allowed, offered {len(alternatives)} compatible alternative slot(s)."
        )
    else:
        reason = (
            f"No technician certified for {visit.appliance} has a slot at {requested_start_str}; "
            f"offered {len(alternatives)} compatible alternative slot(s)."
        )
    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.OFFER_ALTERNATIVES,
        technician_id=active.slot.technician_id if active else None,
        previous_slot=format_slot(active.slot) if active else None,
        new_slot=None,
        reason=reason,
        human_handoff=not bool(alternatives),
        handoff_priority=HandoffPriority.normal if not alternatives else None,
        alternatives=alternatives,
    )
