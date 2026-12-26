from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from backend.app.config import get_settings
from backend.app.database.models import Base
from backend.app.database.mongo import MongoStore
from backend.app.database.postgres import check_postgres_health, make_engine
from backend.app.database.seed import seed_database
from backend.app.rag.knowledge_base import FAQKnowledgeBase


def _ensure_test_database_exists(test_url: str) -> None:
    """Create the test database if it doesn't exist yet on the PostgreSQL server."""
    from urllib.parse import urlparse, urlunparse

    parsed = urlparse(test_url)
    db_name = parsed.path.lstrip("/")
    if not db_name or db_name == "postgres":
        return
    admin_url = urlunparse(parsed._replace(path="/postgres"))
    admin_engine = make_engine(admin_url)
    try:
        with admin_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            exists = conn.execute(
                text("SELECT 1 FROM pg_database WHERE datname = :name"),
                {"name": db_name},
            ).scalar()
            if not exists:
                conn.execute(text(f'CREATE DATABASE "{db_name}"'))
    finally:
        admin_engine.dispose()


@pytest.fixture(scope="session")
def pg_engine():
    settings = get_settings()
    try:
        _ensure_test_database_exists(settings.test_database_url)
    except Exception as exc:
        pytest.fail(
            f"Real PostgreSQL is required for integration tests (TEST_DATABASE_URL={settings.test_database_url}): {exc}"
        )
    eng = make_engine(settings.test_database_url)
    ok, msg = check_postgres_health(eng)
    if not ok:
        eng.dispose()
        pytest.fail(f"PostgreSQL healthcheck failed: {msg}")
    Base.metadata.drop_all(eng)
    Base.metadata.create_all(eng)
    yield eng
    eng.dispose()


@pytest.fixture()
def pg_session(pg_engine):
    Session = sessionmaker(bind=pg_engine, autoflush=False, autocommit=False, expire_on_commit=False)
    with Session() as db:
        seed_database(db, visit_date=get_settings().get_visit_date(), reset=True)
        yield db
        db.rollback()


@pytest.fixture()
def pg_session_factory(pg_engine):
    Session = sessionmaker(bind=pg_engine, autoflush=False, autocommit=False, expire_on_commit=False)
    with Session() as db:
        seed_database(db, visit_date=get_settings().get_visit_date(), reset=True)
    return Session


@pytest.fixture(scope="session")
def mongo_test_store():
    settings = get_settings()
    store = MongoStore(uri=settings.mongodb_uri, db_name=settings.test_mongodb_database, timeout_ms=2500)
    ok, msg = store.health()
    if not ok:
        store.close()
        pytest.fail(f"Real MongoDB is required for integration tests ({settings.mongodb_uri}): {msg}")
    store.ensure_indexes()
    yield store
    store.close()


@pytest.fixture(autouse=False)
def clean_mongo(mongo_test_store):
    for col in ("call_transcripts", "extracted_details", "agent_decisions", "execution_logs"):
        mongo_test_store.db[col].delete_many({})
    yield mongo_test_store


@pytest.fixture(scope="session")
def temp_kb():
    tmp_dir = Path(tempfile.mkdtemp(prefix="serviceflow_chroma_test_"))
    kb = FAQKnowledgeBase(persist_dir=tmp_dir, faq_path=get_settings().resolve_faq_path())
    kb.ingest(force_recreate=True)
    yield kb
    # Release ChromaDB client reference cleanly before cleanup (ignore Windows file locks)
    kb._collection = None
    kb._client = None
    shutil.rmtree(tmp_dir, ignore_errors=True)
