from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.app.config import get_settings


class Base(DeclarativeBase):
    pass


def _resolve_driver_url(url: str) -> str:
    """Use psycopg when available; fall back to pure-Python pg8000 if libpq/psycopg DLL is unavailable."""
    if "+psycopg://" not in url:
        return url
    try:
        import psycopg  # noqa: F401
        return url
    except Exception:
        return url.replace("+psycopg://", "+pg8000://", 1)


def make_engine(database_url: str | None = None):
    raw_url = database_url or get_settings().database_url
    url = _resolve_driver_url(raw_url)
    connect_args = {"timeout": 5} if "+pg8000" in url else {"connect_timeout": 5}
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=10,
        pool_timeout=15,
        connect_args=connect_args,
        future=True,
    )


engine = make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope(session_factory=SessionLocal) -> Generator[Session, None, None]:
    session = session_factory()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def check_postgres_health(target_engine=None) -> tuple[bool, str]:
    eng = target_engine or engine
    try:
        with eng.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True, "ok"
    except Exception as exc:
        return False, str(exc)
