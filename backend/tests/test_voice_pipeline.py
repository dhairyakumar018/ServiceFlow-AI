from __future__ import annotations

import asyncio

from backend.app.voice.providers import AudioCache, list_voice_providers, synthesize_speech_safe
from backend.app.voice.text_normalizer import clean_spoken_text, detect_speech_language


def test_text_normalizer_times_prices_abbreviations_and_markdown():
    raw = "**AC** inspection costs ₹299. Window: 14:00-16:00 (Sources: FAQ-01, FAQ-03). `Slot #5`"
    spoken = clean_spoken_text(raw)
    assert "A C" in spoken
    assert "299 rupees" in spoken
    assert "2 PM to 4 PM" in spoken
    assert "FAQ-01" not in spoken
    assert "Sources:" not in spoken
    assert "**" not in spoken
    assert "`" not in spoken


def test_text_normalizer_refuses_raw_json_and_preserves_hindi():
    assert clean_spoken_text('{"intent": "confirm", "appliance": "ac"}') == ""
    hi = "नमस्ते, एसी से जलने की गंध आ रही है।"
    assert "नमस्ते" in clean_spoken_text(hi)
    assert detect_speech_language(hi) == "hi-IN"
    assert detect_speech_language("Hello, press 1 to confirm") == "en-IN"


def test_audio_cache_dedupes_and_bounds_size():
    cache = AudioCache(max_items=2)
    k1 = cache.make_key("sarvam", "anushka", "hi-IN", "hello", 1.0)
    k2 = cache.make_key("sarvam", "anushka", "hi-IN", "world", 1.0)
    k3 = cache.make_key("sarvam", "anushka", "hi-IN", "third", 1.0)
    cache.set(k1, (b"1", "audio/wav", "bulbul:v3", "anushka"))
    cache.set(k2, (b"2", "audio/wav", "bulbul:v3", "anushka"))
    cache.set(k3, (b"3", "audio/wav", "bulbul:v3", "anushka"))
    assert cache.get(k1) is None  # evicted LRU
    assert cache.get(k2) is not None
    assert cache.get(k3) is not None


def test_voice_providers_catalog_exposes_no_secrets():
    catalog = list_voice_providers()
    serialized = str(catalog).lower()
    assert "api_key" not in serialized
    assert "speech_key" not in serialized
    tts_ids = [p["id"] for p in catalog["tts"]["providers"]]
    stt_ids = [p["id"] for p in catalog["stt"]["providers"]]
    assert {"elevenlabs", "sarvam", "azure", "browser"}.issubset(tts_ids)
    assert {"sarvam", "deepgram", "browser"}.issubset(stt_ids)


def test_synthesize_falls_back_to_browser_when_anonymous_or_unconfigured():
    res = asyncio.run(synthesize_speech_safe("Hello tomorrow", allow_live=False))
    assert res.fallback_to_browser is True
    assert res.provider == "browser"
