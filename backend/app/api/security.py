from __future__ import annotations

import hmac
import threading
import time
from collections import defaultdict, deque
from datetime import date

from fastapi import Header, HTTPException, Request

from backend.app.config import get_settings


class SlidingWindowRateLimiter:
    """Lightweight thread-safe per-IP 60-second sliding-window limiter for public demo protection."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._quota_date: date = date.today()
        self._live_calls_today: int = 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self._quota_date = date.today()
            self._live_calls_today = 0

    def check_ip(self, client_ip: str, limit_per_minute: int) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            bucket = self._hits[client_ip]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit_per_minute:
                retry_after = max(1, int(60 - (now - bucket[0])))
                return False, retry_after
            bucket.append(now)
            return True, 0

    def consume_live_quota(self, daily_cap: int) -> bool:
        today = date.today()
        with self._lock:
            if today != self._quota_date:
                self._quota_date = today
                self._live_calls_today = 0
            if self._live_calls_today >= daily_cap:
                return False
            self._live_calls_today += 1
            return True


limiter = SlidingWindowRateLimiter()


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def require_admin(x_admin_key: str | None = Header(default=None, alias="X-Admin-Key")) -> None:
    """Protect reset, seed, outbox-flush, and test-lab endpoints in public deployments."""
    settings = get_settings()
    if not settings.public_demo_mode and not settings.admin_api_key.strip():
        return
    expected = settings.admin_api_key.strip()
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="Administrative endpoint is disabled because ADMIN_API_KEY is not configured.",
        )
    if not x_admin_key or not hmac.compare_digest(x_admin_key.strip(), expected):
        raise HTTPException(status_code=403, detail="Invalid or missing X-Admin-Key header.")


def check_rate_limit(request: Request) -> None:
    settings = get_settings()
    if not settings.public_demo_mode:
        return
    allowed, retry_after = limiter.check_ip(_client_ip(request), settings.rate_limit_per_minute)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Demo rate limit exceeded. Please wait before trying again.",
            headers={"Retry-After": str(retry_after)},
        )


def resolve_request_llm_mode(
    x_demo_live_key: str | None = Header(default=None, alias="X-Demo-Live-Key"),
) -> str:
    """
    In PUBLIC_DEMO_MODE, anonymous visitors default to deterministic mock mode so API credits
    cannot be exhausted. Live Gemini is enabled only with a valid X-Demo-Live-Key and within
    the daily call cap.
    """
    settings = get_settings()
    if settings.effective_llm_mode != "live":
        return "mock"
    if not settings.public_demo_mode:
        return "live"
    expected = settings.demo_live_access_key.strip()
    if not expected or not x_demo_live_key:
        return "mock"
    if not hmac.compare_digest(x_demo_live_key.strip(), expected):
        return "mock"
    if not limiter.consume_live_quota(settings.daily_live_llm_cap):
        return "mock"
    return "live"
