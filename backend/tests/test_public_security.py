from __future__ import annotations

import pytest
from fastapi import HTTPException

from backend.app.api.security import SlidingWindowRateLimiter, require_admin, resolve_request_llm_mode
from backend.app.config import get_settings


def test_admin_auth_fail_closed_in_public_demo_mode(monkeypatch):
    monkeypatch.setenv("PUBLIC_DEMO_MODE", "true")
    monkeypatch.setenv("ADMIN_API_KEY", "")
    get_settings.cache_clear()
    try:
        with pytest.raises(HTTPException) as exc:
            require_admin(x_admin_key=None)
        assert exc.value.status_code == 503

        monkeypatch.setenv("ADMIN_API_KEY", "test-secret-admin")
        get_settings.cache_clear()
        with pytest.raises(HTTPException) as exc2:
            require_admin(x_admin_key="wrong")
        assert exc2.value.status_code == 403

        # Valid key succeeds
        require_admin(x_admin_key="test-secret-admin")
    finally:
        get_settings.cache_clear()


def test_rate_limiter_enforces_per_ip_window():
    rl = SlidingWindowRateLimiter()
    assert rl.check_ip("203.0.113.10", 2)[0] is True
    assert rl.check_ip("203.0.113.10", 2)[0] is True
    allowed, retry_after = rl.check_ip("203.0.113.10", 2)
    assert allowed is False
    assert retry_after >= 1
    # Different visitor IP is unaffected
    assert rl.check_ip("203.0.113.11", 2)[0] is True


def test_anonymous_public_visitor_gets_mock_mode_and_live_cap(monkeypatch):
    monkeypatch.setenv("PUBLIC_DEMO_MODE", "true")
    monkeypatch.setenv("LLM_MODE", "live")
    monkeypatch.setenv("GOOGLE_API_KEY", "placeholder-key-for-unit-test")
    monkeypatch.setenv("DEMO_LIVE_ACCESS_KEY", "demo-live-pass")
    monkeypatch.setenv("DAILY_LIVE_LLM_CAP", "1")
    get_settings.cache_clear()

    from backend.app.api import security as sec

    sec.limiter.reset()
    try:
        # Anonymous visitor -> deterministic mock mode
        assert resolve_request_llm_mode(x_demo_live_key=None) == "mock"
        assert resolve_request_llm_mode(x_demo_live_key="bad-key") == "mock"
        # Authenticated live visitor -> allowed once within daily cap
        assert resolve_request_llm_mode(x_demo_live_key="demo-live-pass") == "live"
        # Exceeding cap gracefully falls back to mock
        assert resolve_request_llm_mode(x_demo_live_key="demo-live-pass") == "mock"
    finally:
        sec.limiter.reset()
        get_settings.cache_clear()
