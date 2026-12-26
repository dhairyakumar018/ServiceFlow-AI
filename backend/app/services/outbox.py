from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.database.models import OutboxEvent
from backend.app.database.mongo import MongoStore, mongo_store


def flush_outbox(
    db: Session,
    *,
    store: MongoStore | None = None,
    limit: int = 50,
    max_attempts: int = 5,
) -> dict[str, Any]:
    """
    Deliver pending PostgreSQL outbox events into MongoDB idempotently.

    If MongoDB is temporarily unavailable, events stay 'pending' with incremented attempts
    and last_error recorded — PostgreSQL business writes remain safe and retryable.
    """
    target_store = store or mongo_store
    events = db.scalars(
        select(OutboxEvent)
        .where(
            OutboxEvent.delivery_status.in_(("pending", "failed")),
            OutboxEvent.attempts < max_attempts,
        )
        .order_by(OutboxEvent.id.asc())
        .limit(limit)
    ).all()

    delivered = 0
    failed = 0
    errors: list[str] = []

    for evt in events:
        evt.attempts += 1
        try:
            target_store.upsert_document(
                collection=evt.collection,
                event_key=evt.event_key,
                document=evt.payload,
            )
            evt.delivery_status = "delivered"
            evt.delivered_at = datetime.now(timezone.utc)
            evt.last_error = None
            delivered += 1
        except Exception as exc:
            evt.delivery_status = "failed"
            evt.last_error = str(exc)[:500]
            failed += 1
            errors.append(f"{evt.event_key}: {evt.last_error}")

    db.commit()
    return {
        "processed": len(events),
        "delivered": delivered,
        "failed": failed,
        "errors": errors,
    }
