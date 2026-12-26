from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.orm import Session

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


def seed_database(db: Session, visit_date: date | None = None, reset: bool = False) -> dict[str, Any]:
    """Seed exactly 10 visits for tomorrow, 3 technicians, non-overlapping slots, and 4 waitlisted customers."""
    target_date = visit_date or get_settings().get_visit_date()

    if reset:
        for table in (
            OutboxEvent.__tablename__,
            GraphRun.__tablename__,
            HandoffCase.__tablename__,
            CallResponse.__tablename__,
            FinalSchedule.__tablename__,
            WaitingList.__tablename__,
            Visit.__tablename__,
            TechnicianSlot.__tablename__,
            Technician.__tablename__,
            Customer.__tablename__,
        ):
            db.execute(text(f"TRUNCATE TABLE {table} RESTART IDENTITY CASCADE"))
        db.flush()

    existing_visits = db.scalar(select(Visit.id).where(Visit.visit_date == target_date).limit(1))
    if existing_visits is not None:
        return {
            "status": "already_seeded",
            "visit_date": target_date.isoformat(),
            "visits": db.query(Visit).filter(Visit.visit_date == target_date).count(),
            "technicians": db.query(Technician).count(),
            "waitlist": db.query(WaitingList).count(),
        }

    # 3 technicians with distinct overlapping appliance skills
    techs = [
        Technician(
            name="Rajesh Verma",
            skills=["air_conditioner", "refrigerator"],
            active=True,
        ),
        Technician(
            name="Amit Sharma",
            skills=["washing_machine", "microwave", "refrigerator"],
            active=True,
        ),
        Technician(
            name="Vikram Nair",
            skills=["air_conditioner", "washing_machine"],
            active=True,
        ),
    ]
    db.add_all(techs)
    db.flush()

    # 4 non-overlapping 2-hour windows per technician = 12 total slots
    windows = [
        (time(9, 0), time(11, 0)),
        (time(11, 0), time(13, 0)),
        (time(14, 0), time(16, 0)),
        (time(16, 0), time(18, 0)),
    ]
    slot_map: dict[tuple[str, str], TechnicianSlot] = {}
    for tech in techs:
        for start_t, end_t in windows:
            slot = TechnicianSlot(
                technician_id=tech.id,
                visit_date=target_date,
                start_time=start_t,
                end_time=end_t,
            )
            db.add(slot)
            slot_map[(tech.name, start_t.strftime("%H:%M"))] = slot
    db.flush()

    # 10 customers with booked visits for tomorrow (synthetic data only)
    visit_specs = [
        ("Aarav Mehta", "+91-90000-00101", "en", "12 MG Road", "Near Metro Gate 2", "air_conditioner", "AC not cooling", "Rajesh Verma", "09:00"),
        ("Priya Iyer", "+91-90000-00102", "hi", "45 Indiranagar", "Near SBI Bank", "refrigerator", "Fridge compressor noise", "Rajesh Verma", "11:00"),
        ("Rohan Gupta", "+91-90000-00103", "en", "88 Koramangala", "Opposite City Mall", "air_conditioner", "AC gas check", "Rajesh Verma", "14:00"),
        ("Neha Kulkarni", "+91-90000-00104", "hi-en", "23 Jayanagar", "Near Temple Circle", "refrigerator", "Cooling issue in freezer", "Rajesh Verma", "16:00"),
        ("Siddharth Rao", "+91-90000-00105", "en", "19 HSR Layout", "Behind Post Office", "washing_machine", "Water leakage", "Amit Sharma", "09:00"),
        ("Kavita Singh", "+91-90000-00106", "hi", "56 Whitefield", "Near Apollo Pharmacy", "microwave", "Microwave not heating", "Amit Sharma", "11:00"),
        ("Arjun Malhotra", "+91-90000-00107", "en", "31 BTM Layout", "Near Water Tank", "refrigerator", "Ice buildup issue", "Amit Sharma", "14:00"),
        # NOTE: Amit Sharma 16:00-18:00 intentionally OPEN (supports WM/MW/Fridge alternatives!)
        ("Meera Joshi", "+91-90000-00108", "en", "74 Malleswaram", "Near Bus Stop", "air_conditioner", "AC water dripping", "Vikram Nair", "09:00"),
        ("Karan Desai", "+91-90000-00109", "hi-en", "10 Rajajinagar", "Near Big Bazaar", "washing_machine", "Drum not spinning", "Vikram Nair", "11:00"),
        ("Ananya Patel", "+91-90000-00110", "en", "62 Hebbal", "Near Lake Park", "air_conditioner", "General servicing", "Vikram Nair", "14:00"),
        # NOTE: Vikram Nair 16:00-18:00 intentionally OPEN (supports AC/WM alternatives!)
        # NOTE: 14:00-16:00 is FULL across all 3 technicians -> ideal for Case 5 testing!
    ]

    for name, phone, lang, address, landmark, appliance, problem, tech_name, start_str in visit_specs:
        cust = Customer(
            name=name,
            phone=phone,
            language=lang,
            address=address,
            landmark=landmark,
            do_not_call=False,
        )
        db.add(cust)
        db.flush()

        visit = Visit(
            customer_id=cust.id,
            appliance=appliance,
            problem_summary=problem,
            landmark=landmark,
            visit_date=target_date,
            status="scheduled",
            retry_count=0,
            version=1,
        )
        db.add(visit)
        db.flush()

        slot = slot_map[(tech_name, start_str)]
        db.add(
            FinalSchedule(
                visit_id=visit.id,
                slot_id=slot.id,
                status="reserved",
                decision_reason="Initial tomorrow booking awaiting confirmation call.",
            )
        )

    # 4 waitlisted customers (synthetic data only)
    now = datetime.now(timezone.utc)
    waitlist_specs = [
        ("Deepak Verma", "+91-90000-00201", "hi", "14 JP Nagar", "Near Metro Station", "air_conditioner", 1, "14:00-16:00", -40),
        ("Sneha Reddy", "+91-90000-00202", "en", "91 Marathahalli", "Near Flyover", "refrigerator", 1, "11:00-13:00", -30),
        ("Vivek Mishra", "+91-90000-00203", "hi-en", "7 Bellandur", "Near Tech Park Gate", "washing_machine", 2, "09:00-11:00", -20),
        ("Pooja Nair", "+91-90000-00204", "en", "28 Banashankari", "Near Park Corner", "microwave", 3, "11:00-13:00", -10),
    ]
    for name, phone, lang, address, landmark, appliance, priority, pref_slot, offset_min in waitlist_specs:
        cust = Customer(
            name=name,
            phone=phone,
            language=lang,
            address=address,
            landmark=landmark,
            do_not_call=False,
        )
        db.add(cust)
        db.flush()
        db.add(
            WaitingList(
                customer_id=cust.id,
                appliance=appliance,
                priority=priority,
                preferred_slot=pref_slot,
                status="waiting",
                created_at=now + timedelta(minutes=offset_min),
            )
        )

    db.commit()
    return {
        "status": "seeded",
        "visit_date": target_date.isoformat(),
        "visits": len(visit_specs),
        "technicians": len(techs),
        "slots": len(slot_map),
        "waitlist": len(waitlist_specs),
    }


if __name__ == "__main__":
    from backend.app.database.postgres import SessionLocal

    with SessionLocal() as session:
        result = seed_database(session, reset=False)
        print(result)
