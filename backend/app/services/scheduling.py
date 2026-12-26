from __future__ import annotations

from datetime import datetime, time, timezone
from typing import Any

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from backend.app.database.models import (
    CallResponse,
    Customer,
    FinalSchedule,
    HandoffCase,
    OutboxEvent,
    Technician,
    TechnicianSlot,
    Visit,
    WaitingList,
)
from backend.app.schemas.domain import (
    AlternativeSlot,
    DecisionCode,
    DecisionResult,
    HandoffPriority,
    WaitlistOffer,
)

ACTIVE_SCHEDULE_STATUSES = ("reserved", "confirmed", "pending")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def format_slot(slot: TechnicianSlot | None, tech_name: str | None = None) -> str | None:
    if slot is None:
        return None
    name = tech_name or (slot.technician.name if slot.technician else f"Tech#{slot.technician_id}")
    return f"{name} {slot.visit_date.isoformat()} {slot.start_time.strftime('%H:%M')}-{slot.end_time.strftime('%H:%M')}"


def parse_hhmm(value: str | None) -> time | None:
    if not value:
        return None
    parts = value.strip().split(":")
    if len(parts) != 2:
        return None
    try:
        return time(int(parts[0]), int(parts[1]))
    except ValueError:
        return None


def queue_outbox_event(
    db: Session,
    event_key: str,
    event_type: str,
    collection: str,
    payload: dict[str, Any],
) -> None:
    """Write an idempotent outbox record in the same PostgreSQL transaction."""
    existing = db.scalar(select(OutboxEvent.id).where(OutboxEvent.event_key == event_key))
    if existing is not None:
        return
    db.add(
        OutboxEvent(
            event_key=event_key,
            event_type=event_type,
            collection=collection,
            payload=payload,
            delivery_status="pending",
            attempts=0,
        )
    )


def get_active_schedule_entry(db: Session, visit_id: int, for_update: bool = False) -> FinalSchedule | None:
    stmt = (
        select(FinalSchedule)
        .options(joinedload(FinalSchedule.slot).joinedload(TechnicianSlot.technician))
        .where(
            FinalSchedule.visit_id == visit_id,
            FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES),
        )
    )
    if for_update:
        stmt = stmt.with_for_update(of=FinalSchedule)
    return db.scalar(stmt)


def record_call_response(
    db: Session,
    *,
    visit_id: int,
    run_id: str | None,
    event_id: str,
    attempt: int,
    input_type: str,
    response: str,
    outcome: str,
) -> bool:
    """Idempotently record a call response. Returns True if newly inserted, False if duplicate."""
    existing = db.scalar(select(CallResponse.id).where(CallResponse.event_id == event_id))
    if existing is not None:
        return False
    db.add(
        CallResponse(
            visit_id=visit_id,
            run_id=run_id,
            event_id=event_id,
            attempt=attempt,
            input_type=input_type,
            response=response,
            outcome=outcome,
        )
    )
    db.flush()
    return True


def find_compatible_open_slots(
    db: Session,
    *,
    visit_date,
    appliance: str,
    preferred_start: time | None = None,
    exclude_slot_id: int | None = None,
) -> list[AlternativeSlot]:
    """Return open, skill-compatible slots for visit_date ordered by closeness to preferred_start."""
    occupied_subq = select(FinalSchedule.slot_id).where(
        FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES)
    )
    stmt = (
        select(TechnicianSlot)
        .join(Technician, Technician.id == TechnicianSlot.technician_id)
        .options(joinedload(TechnicianSlot.technician))
        .where(
            TechnicianSlot.visit_date == visit_date,
            Technician.active.is_(True),
            ~TechnicianSlot.id.in_(occupied_subq),
        )
        .order_by(TechnicianSlot.start_time.asc(), TechnicianSlot.id.asc())
    )
    if exclude_slot_id is not None:
        stmt = stmt.where(TechnicianSlot.id != exclude_slot_id)

    slots = db.scalars(stmt).all()
    compatible = [s for s in slots if appliance in (s.technician.skills or [])]

    if preferred_start is not None:
        pref_minutes = preferred_start.hour * 60 + preferred_start.minute
        compatible.sort(
            key=lambda s: (
                abs((s.start_time.hour * 60 + s.start_time.minute) - pref_minutes),
                s.start_time,
                s.id,
            )
        )

    return [
        AlternativeSlot(
            slot_id=s.id,
            technician_id=s.technician_id,
            technician_name=s.technician.name,
            visit_date=s.visit_date,
            start_time=s.start_time,
            end_time=s.end_time,
        )
        for s in compatible
    ]


def find_slots_at_window(
    db: Session,
    *,
    visit_date,
    appliance: str,
    requested_start: time,
) -> tuple[list[TechnicianSlot], list[TechnicianSlot]]:
    """Return (compatible_all_at_window, compatible_open_at_window) for requested start time."""
    stmt = (
        select(TechnicianSlot)
        .join(Technician, Technician.id == TechnicianSlot.technician_id)
        .options(joinedload(TechnicianSlot.technician))
        .where(
            TechnicianSlot.visit_date == visit_date,
            TechnicianSlot.start_time <= requested_start,
            TechnicianSlot.end_time > requested_start,
            Technician.active.is_(True),
        )
        .order_by(TechnicianSlot.id.asc())
    )
    all_window = [s for s in db.scalars(stmt).all() if appliance in (s.technician.skills or [])]
    if not all_window:
        return [], []

    occupied_ids = set(
        db.scalars(
            select(FinalSchedule.slot_id).where(
                FinalSchedule.slot_id.in_([s.id for s in all_window]),
                FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES),
            )
        ).all()
    )
    open_window = [s for s in all_window if s.id not in occupied_ids]
    return all_window, open_window


def confirm_visit(
    db: Session,
    *,
    visit_id: int,
    problem: str | None = None,
    landmark: str | None = None,
    reason: str | None = None,
) -> DecisionResult:
    """Confirm a visit while preserving its existing reserved slot atomically."""
    visit = db.scalar(select(Visit).where(Visit.id == visit_id).with_for_update())
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")

    active = get_active_schedule_entry(db, visit_id, for_update=True)
    if problem:
        visit.problem_summary = problem
    if landmark:
        visit.landmark = landmark
        customer = db.get(Customer, visit.customer_id)
        if customer:
            customer.landmark = landmark

    visit.status = "confirmed"
    visit.version += 1

    final_reason = reason or "Customer confirmed tomorrow's visit; existing technician slot retained."
    slot_label = None
    tech_id = None
    if active is not None:
        active.status = "confirmed"
        active.decision_reason = final_reason
        slot_label = format_slot(active.slot)
        tech_id = active.slot.technician_id

    db.flush()
    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.CONFIRM_VISIT,
        technician_id=tech_id,
        previous_slot=slot_label,
        new_slot=slot_label,
        reason=final_reason,
        human_handoff=False,
    )


def find_and_offer_waitlist(db: Session, *, released_slot: TechnicianSlot) -> WaitlistOffer | None:
    """Match the highest-priority eligible waiting customer for a newly freed slot (requires acceptance)."""
    tech = db.get(Technician, released_slot.technician_id)
    if tech is None or not tech.active:
        return None
    skills = set(tech.skills or [])
    slot_window = f"{released_slot.start_time.strftime('%H:%M')}-{released_slot.end_time.strftime('%H:%M')}"

    candidates = db.scalars(
        select(WaitingList)
        .join(Customer, Customer.id == WaitingList.customer_id)
        .options(joinedload(WaitingList.customer))
        .where(
            WaitingList.status == "waiting",
            Customer.do_not_call.is_(False),
            WaitingList.appliance.in_(list(skills)) if skills else False,
        )
        .order_by(WaitingList.priority.asc(), WaitingList.created_at.asc())
        .with_for_update(of=WaitingList, skip_locked=True)
    ).all()

    if not candidates:
        return None

    # Prefer candidate whose preferred_slot matches the freed window, while respecting priority order
    chosen = next(
        (c for c in candidates if c.preferred_slot == slot_window),
        candidates[0],
    )
    chosen.status = "offered"
    chosen.offered_slot_id = released_slot.id
    db.flush()

    return WaitlistOffer(
        waitlist_id=chosen.id,
        customer_id=chosen.customer_id,
        customer_name=chosen.customer.name,
        appliance=chosen.appliance,
        priority=chosen.priority,
        slot_id=released_slot.id,
        status=chosen.status,
    )


def cancel_visit(
    db: Session,
    *,
    visit_id: int,
    reason: str | None = None,
) -> DecisionResult:
    """Cancel a visit explicitly, release its slot atomically, and offer the freed slot to eligible waitlist."""
    visit = db.scalar(select(Visit).where(Visit.id == visit_id).with_for_update())
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")

    active = get_active_schedule_entry(db, visit_id, for_update=True)
    prev_slot_label = None
    prev_tech_id = None
    waitlist_offer: WaitlistOffer | None = None

    final_reason = reason or "Customer explicitly cancelled; slot released."
    if active is not None:
        released_slot = db.get(TechnicianSlot, active.slot_id)
        prev_slot_label = format_slot(active.slot)
        prev_tech_id = active.slot.technician_id
        active.status = "released"
        active.decision_reason = final_reason
        db.flush()
        if released_slot is not None:
            waitlist_offer = find_and_offer_waitlist(db, released_slot=released_slot)
            if waitlist_offer is not None:
                final_reason = (
                    f"Cancelled by customer; freed slot offered to waitlisted {waitlist_offer.customer_name} "
                    f"(priority {waitlist_offer.priority}) awaiting acceptance."
                )
                active.decision_reason = final_reason

    visit.status = "cancelled"
    visit.version += 1
    db.flush()

    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.CANCEL_VISIT,
        technician_id=prev_tech_id,
        previous_slot=prev_slot_label,
        new_slot=None,
        reason=final_reason,
        human_handoff=False,
        waitlist_offer=waitlist_offer,
    )


def atomic_reschedule_visit(
    db: Session,
    *,
    visit_id: int,
    target_slot_id: int,
    problem: str | None = None,
    landmark: str | None = None,
    reason: str | None = None,
) -> DecisionResult:
    """
    Atomically move a visit from its current slot to target_slot_id inside a single transaction.

    Lock order:
      1. Visit row (FOR UPDATE)
      2. Relevant TechnicianSlot rows ordered by ascending slot ID (prevents deadlocks)
      3. Recheck availability + skill compatibility
      4. Use SAVEPOINT to release old slot and insert replacement; on IntegrityError rollback
         the savepoint so the ORIGINAL booking is guaranteed preserved!
    """
    visit = db.scalar(select(Visit).where(Visit.id == visit_id).with_for_update())
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")

    active = get_active_schedule_entry(db, visit_id, for_update=True)
    current_slot_id = active.slot_id if active else None

    # Consistent ascending lock ordering on TechnicianSlot rows avoids AB-BA deadlocks.
    slot_ids_to_lock = sorted({sid for sid in (current_slot_id, target_slot_id) if sid is not None})
    locked_slots = {
        s.id: s
        for s in db.scalars(
            select(TechnicianSlot)
            .options(joinedload(TechnicianSlot.technician))
            .where(TechnicianSlot.id.in_(slot_ids_to_lock))
            .order_by(TechnicianSlot.id.asc())
            .with_for_update(of=TechnicianSlot)
        ).all()
    }

    target_slot = locked_slots.get(target_slot_id)
    if target_slot is None:
        raise ValueError(f"Target slot {target_slot_id} not found")

    if visit.appliance not in (target_slot.technician.skills or []):
        alternatives = find_compatible_open_slots(
            db,
            visit_date=visit.visit_date,
            appliance=visit.appliance,
            preferred_start=target_slot.start_time,
            exclude_slot_id=current_slot_id,
        )
        return DecisionResult(
            visit_id=visit.id,
            decision=DecisionCode.OFFER_ALTERNATIVES,
            technician_id=active.slot.technician_id if active else None,
            previous_slot=format_slot(active.slot) if active else None,
            new_slot=None,
            reason=f"Technician {target_slot.technician.name} is not certified for {visit.appliance}; offered compatible alternatives.",
            human_handoff=False,
            alternatives=alternatives,
        )

    if current_slot_id == target_slot_id:
        return confirm_visit(
            db,
            visit_id=visit_id,
            problem=problem,
            landmark=landmark,
            reason="Requested slot matches current booking; visit confirmed without moving.",
        )

    # Check if target slot is already occupied
    occupant = db.scalar(
        select(FinalSchedule).where(
            FinalSchedule.slot_id == target_slot_id,
            FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES),
        )
    )
    if occupant is not None:
        alternatives = find_compatible_open_slots(
            db,
            visit_date=visit.visit_date,
            appliance=visit.appliance,
            preferred_start=target_slot.start_time,
            exclude_slot_id=current_slot_id,
        )
        return DecisionResult(
            visit_id=visit.id,
            decision=DecisionCode.OFFER_ALTERNATIVES,
            technician_id=active.slot.technician_id if active else None,
            previous_slot=format_slot(active.slot) if active else None,
            new_slot=None,
            reason="Requested slot is already full; original booking preserved and compatible alternatives offered.",
            human_handoff=False,
            alternatives=alternatives,
        )

    prev_slot_label = format_slot(active.slot) if active else None
    released_slot = locked_slots.get(current_slot_id) if current_slot_id else None
    new_slot_label = format_slot(target_slot)
    final_reason = reason or f"Atomically rescheduled to {new_slot_label}."

    try:
        with db.begin_nested():
            if active is not None:
                active.status = "released"
                active.decision_reason = f"Released during reschedule to {new_slot_label}."
                db.flush()

            new_entry = FinalSchedule(
                visit_id=visit.id,
                slot_id=target_slot.id,
                status="confirmed",
                decision_reason=final_reason,
            )
            db.add(new_entry)
            db.flush()

            if problem:
                visit.problem_summary = problem
            if landmark:
                visit.landmark = landmark
            visit.status = "rescheduled"
            visit.version += 1
            db.flush()
    except IntegrityError:
        # Savepoint rolled back cleanly -> original booking remains intact!
        alternatives = find_compatible_open_slots(
            db,
            visit_date=visit.visit_date,
            appliance=visit.appliance,
            preferred_start=target_slot.start_time,
            exclude_slot_id=current_slot_id,
        )
        return DecisionResult(
            visit_id=visit.id,
            decision=DecisionCode.OFFER_ALTERNATIVES,
            technician_id=active.slot.technician_id if active else None,
            previous_slot=prev_slot_label,
            new_slot=None,
            reason="Concurrent booking conflict detected on requested slot; original booking preserved.",
            human_handoff=False,
            alternatives=alternatives,
        )

    waitlist_offer = None
    if released_slot is not None:
        waitlist_offer = find_and_offer_waitlist(db, released_slot=released_slot)
        if waitlist_offer is not None:
            final_reason += (
                f" Freed slot offered to waitlisted {waitlist_offer.customer_name} awaiting acceptance."
            )

    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.RESCHEDULE_VISIT,
        technician_id=target_slot.technician_id,
        previous_slot=prev_slot_label,
        new_slot=new_slot_label,
        reason=final_reason,
        human_handoff=False,
        waitlist_offer=waitlist_offer,
    )


def accept_waitlist_offer(
    db: Session,
    *,
    waitlist_id: int,
    accepted: bool,
) -> DecisionResult:
    """Confirm a waitlisted customer's acceptance into a freed slot, or re-offer on decline."""
    wl = db.scalar(
        select(WaitingList)
        .options(joinedload(WaitingList.customer))
        .where(WaitingList.id == waitlist_id)
        .with_for_update(of=WaitingList)
    )
    if wl is None:
        raise ValueError(f"Waitlist entry {waitlist_id} not found")
    if wl.status != "offered" or wl.offered_slot_id is None:
        raise ValueError(f"Waitlist entry {waitlist_id} has no active offer (status={wl.status})")

    slot = db.scalar(
        select(TechnicianSlot)
        .options(joinedload(TechnicianSlot.technician))
        .where(TechnicianSlot.id == wl.offered_slot_id)
        .with_for_update(of=TechnicianSlot)
    )
    if slot is None:
        raise ValueError(f"Offered slot {wl.offered_slot_id} no longer exists")

    if not accepted:
        wl.status = "declined"
        wl.offered_slot_id = None
        db.flush()
        next_offer = find_and_offer_waitlist(db, released_slot=slot)
        return DecisionResult(
            visit_id=0,
            decision=DecisionCode.FILL_FROM_WAITLIST,
            technician_id=slot.technician_id,
            previous_slot=None,
            new_slot=format_slot(slot),
            reason=(
                f"{wl.customer.name} declined; slot re-offered to {next_offer.customer_name}."
                if next_offer
                else f"{wl.customer.name} declined; no other eligible waitlisted customer."
            ),
            waitlist_offer=next_offer,
        )

    # Verify slot is still free inside the same transaction
    occupant = db.scalar(
        select(FinalSchedule).where(
            FinalSchedule.slot_id == slot.id,
            FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES),
        )
    )
    if occupant is not None:
        wl.status = "waiting"
        wl.offered_slot_id = None
        db.flush()
        raise ValueError(f"Slot {slot.id} was already booked by another visit")

    new_visit = Visit(
        customer_id=wl.customer_id,
        appliance=wl.appliance,
        problem_summary="Waitlist booking",
        landmark=wl.customer.landmark,
        visit_date=slot.visit_date,
        status="confirmed",
        retry_count=0,
        version=1,
    )
    db.add(new_visit)
    db.flush()

    slot_label = format_slot(slot)
    reason = f"Waitlisted customer {wl.customer.name} (priority {wl.priority}) accepted freed slot {slot_label}."
    db.add(
        FinalSchedule(
            visit_id=new_visit.id,
            slot_id=slot.id,
            status="confirmed",
            decision_reason=reason,
        )
    )
    wl.status = "accepted"
    db.flush()

    return DecisionResult(
        visit_id=new_visit.id,
        decision=DecisionCode.FILL_FROM_WAITLIST,
        technician_id=slot.technician_id,
        previous_slot=None,
        new_slot=slot_label,
        reason=reason,
    )


def book_slot_direct(db: Session, *, visit_id: int, slot_id: int, status: str = "confirmed", reason: str = "Booked") -> FinalSchedule:
    """Low-level transactional booking helper (used by concurrency tests and operator resolution)."""
    entry = FinalSchedule(visit_id=visit_id, slot_id=slot_id, status=status, decision_reason=reason)
    db.add(entry)
    db.flush()
    return entry


def persist_opt_out(db: Session, *, visit_id: int) -> DecisionResult:
    """Persist do_not_call=True WITHOUT implying visit cancellation."""
    visit = db.scalar(select(Visit).where(Visit.id == visit_id).with_for_update())
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")
    customer = db.scalar(select(Customer).where(Customer.id == visit.customer_id).with_for_update())
    if customer is None:
        raise ValueError(f"Customer {visit.customer_id} not found")

    customer.do_not_call = True
    customer.opted_out_at = _utcnow()
    # Keep active booking intact (opt-out != cancellation), flag visit for human follow-up if needed
    active = get_active_schedule_entry(db, visit_id)
    slot_label = format_slot(active.slot) if active else None
    tech_id = active.slot.technician_id if active else None
    visit.status = "opted_out"
    visit.version += 1
    db.flush()

    return DecisionResult(
        visit_id=visit.id,
        decision=DecisionCode.OPT_OUT_SUPPRESSED,
        technician_id=tech_id,
        previous_slot=slot_label,
        new_slot=slot_label,
        reason="Opt-out saved; future calls suppressed. Existing booking NOT cancelled automatically.",
        human_handoff=False,
    )


def record_no_answer_attempt(db: Session, *, visit_id: int, max_retries: int) -> DecisionResult:
    """Increment retry count and RETAIN existing booking on no answer."""
    visit = db.scalar(select(Visit).where(Visit.id == visit_id).with_for_update())
    if visit is None:
        raise ValueError(f"Visit {visit_id} not found")
    active = get_active_schedule_entry(db, visit_id)
    slot_label = format_slot(active.slot) if active else None
    tech_id = active.slot.technician_id if active else None

    visit.retry_count += 1
    visit.version += 1
    if visit.retry_count <= max_retries:
        visit.status = "retry_pending"
        decision = DecisionCode.RETRY_CALL
        reason = f"No answer (attempt {visit.retry_count}/{max_retries}); retry queued and booking retained."
        handoff = False
        prio = None
    else:
        visit.status = "handoff_pending"
        decision = DecisionCode.RETAIN_PENDING_NO_ANSWER
        reason = f"No answer after {visit.retry_count} attempts; booking retained and routed to human review."
        handoff = True
        prio = HandoffPriority.normal
    db.flush()

    return DecisionResult(
        visit_id=visit.id,
        decision=decision,
        technician_id=tech_id,
        previous_slot=slot_label,
        new_slot=slot_label,
        reason=reason,
        human_handoff=handoff,
        handoff_priority=prio,
    )


def create_handoff_case(
    db: Session,
    *,
    visit_id: int,
    run_id: str | None,
    event_id: str | None,
    reason: str,
    priority: str = "normal",
    update_visit_status: bool = True,
) -> HandoffCase:
    """Idempotently create a human handoff case."""
    if event_id:
        existing = db.scalar(select(HandoffCase).where(HandoffCase.event_id == event_id))
        if existing is not None:
            return existing
    case = HandoffCase(
        visit_id=visit_id,
        run_id=run_id,
        event_id=event_id,
        reason=reason,
        priority=priority,
        status="open",
    )
    db.add(case)
    if update_visit_status:
        visit = db.get(Visit, visit_id)
        if visit and visit.status not in ("cancelled", "opted_out"):
            visit.status = "handoff_pending"
            visit.version += 1
    db.flush()
    return case


def get_tomorrow_schedule_rows(db: Session, visit_date=None) -> list[dict[str, Any]]:
    """Canonical query listing tomorrow's active schedule ordered by technician and start_time."""
    stmt = (
        select(
            FinalSchedule.id.label("schedule_id"),
            Technician.id.label("technician_id"),
            Technician.name.label("technician"),
            TechnicianSlot.id.label("slot_id"),
            TechnicianSlot.visit_date.label("visit_date"),
            TechnicianSlot.start_time.label("start_time"),
            TechnicianSlot.end_time.label("end_time"),
            Visit.id.label("visit_id"),
            Customer.id.label("customer_id"),
            Customer.name.label("customer"),
            Customer.do_not_call.label("do_not_call"),
            Visit.appliance.label("appliance"),
            Visit.problem_summary.label("problem"),
            Visit.landmark.label("landmark"),
            FinalSchedule.status.label("status"),
            FinalSchedule.decision_reason.label("reason"),
        )
        .join(TechnicianSlot, FinalSchedule.slot_id == TechnicianSlot.id)
        .join(Technician, TechnicianSlot.technician_id == Technician.id)
        .join(Visit, FinalSchedule.visit_id == Visit.id)
        .join(Customer, Visit.customer_id == Customer.id)
        .where(FinalSchedule.status.in_(ACTIVE_SCHEDULE_STATUSES))
    )
    if visit_date is not None:
        stmt = stmt.where(TechnicianSlot.visit_date == visit_date)
    stmt = stmt.order_by(Technician.name.asc(), TechnicianSlot.start_time.asc())

    rows = db.execute(stmt).mappings().all()
    return [
        {
            **dict(r),
            "visit_date": r["visit_date"].isoformat(),
            "start_time": r["start_time"].strftime("%H:%M"),
            "end_time": r["end_time"].strftime("%H:%M"),
        }
        for r in rows
    ]
