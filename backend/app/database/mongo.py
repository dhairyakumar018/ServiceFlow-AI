from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

from backend.app.config import get_settings

COLLECTIONS = (
    "call_transcripts",
    "extracted_details",
    "agent_decisions",
    "execution_logs",
)


class MongoStore:
    def __init__(self, uri: str | None = None, db_name: str | None = None, timeout_ms: int = 3000):
        settings = get_settings()
        self.uri = uri or settings.mongodb_uri
        self.db_name = db_name or settings.mongodb_database
        self.timeout_ms = timeout_ms
        self._client: MongoClient | None = None
        self._indexes_ensured = False

    def _get_client(self) -> MongoClient:
        if self._client is None:
            self._client = MongoClient(
                self.uri,
                serverSelectionTimeoutMS=self.timeout_ms,
                connectTimeoutMS=self.timeout_ms,
                socketTimeoutMS=self.timeout_ms,
            )
        return self._client

    @property
    def db(self) -> Database:
        return self._get_client()[self.db_name]

    def ensure_indexes(self) -> None:
        if self._indexes_ensured:
            return
        db = self.db
        for name in COLLECTIONS:
            db[name].create_index([("event_key", ASCENDING)], unique=True, name=f"uq_{name}_event_key")
            db[name].create_index([("run_id", ASCENDING), ("timestamp", DESCENDING)], name=f"ix_{name}_run_ts")
            db[name].create_index([("visit_id", ASCENDING)], name=f"ix_{name}_visit")
        db["agent_decisions"].create_index([("human_handoff", ASCENDING)], name="ix_decisions_handoff")
        self._indexes_ensured = True

    def health(self) -> tuple[bool, str]:
        try:
            self._get_client().admin.command("ping")
            return True, "ok"
        except Exception as exc:
            return False, str(exc)

    def upsert_document(self, collection: str, event_key: str, document: dict[str, Any]) -> None:
        """Idempotent upsert keyed by unique event_key so retries never duplicate records."""
        if collection not in COLLECTIONS:
            raise ValueError(f"Unsupported MongoDB collection: {collection!r}")
        self.ensure_indexes()
        doc = {
            **document,
            "event_key": event_key,
            "synced_at": datetime.now(timezone.utc).isoformat(),
        }
        self.db[collection].update_one(
            {"event_key": event_key},
            {"$set": doc},
            upsert=True,
        )

    def find_run_logs(self, run_id: str) -> dict[str, list[dict[str, Any]]]:
        result: dict[str, list[dict[str, Any]]] = {}
        for name in COLLECTIONS:
            cursor = self.db[name].find({"run_id": run_id}, {"_id": 0}).sort("timestamp", ASCENDING)
            result[name] = list(cursor)
        return result

    def find_human_handoffs(self, limit: int = 100) -> list[dict[str, Any]]:
        """Query MongoDB for decisions escalated to human review: db.agent_decisions.find({human_handoff: true})."""
        cursor = (
            self.db["agent_decisions"]
            .find({"human_handoff": True}, {"_id": 0})
            .sort("timestamp", DESCENDING)
            .limit(limit)
        )
        return list(cursor)

    def find_recent_decisions(self, limit: int = 50) -> list[dict[str, Any]]:
        cursor = self.db["agent_decisions"].find({}, {"_id": 0}).sort("timestamp", DESCENDING).limit(limit)
        return list(cursor)

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None


mongo_store = MongoStore()
