from __future__ import annotations

import re


def detect_speech_language(text: str, preferred: str = "auto") -> str:
    """Detect hi-IN vs en-IN for consistent multilingual TTS pronunciation."""
    if preferred in ("hi-IN", "en-IN"):
        return preferred
    if re.search(r"[\u0900-\u097F]", text or ""):
        return "hi-IN"
    return "en-IN"


def _hour_to_spoken(hour_24: int, minute: int) -> str:
    suffix = "AM" if hour_24 < 12 else "PM"
    h12 = hour_24 % 12 or 12
    if minute == 0:
        return f"{h12} {suffix}"
    return f"{h12}:{minute:02d} {suffix}"


def normalize_for_speech(text: str) -> str:
    return _normalize(str(text or ""))


def _normalize(raw: str) -> str:
    """
    Prepare customer-facing agent messages for natural Indian customer-service TTS:
    - Never speak raw JSON, Markdown, or internal source tags.
    - Convert 24h windows ('14:00-16:00') to natural spoken form ('2 PM to 4 PM').
    - Convert ₹299 to '299 rupees'.
    - Expand common technical abbreviations gracefully.
    """
    s = raw.strip()
    if not s:
        return ""

    # Refuse to read raw JSON payloads aloud
    if (s.startswith("{") and s.endswith("}")) or (s.startswith("[") and s.endswith("]")):
        return ""

    # Strip markdown code blocks, formatting, and source citations
    s = re.sub(r"```[\s\S]*?```", "", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    s = re.sub(r"\(sources?:\s*[^)]+\)", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\bFAQ-\d+\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\[[^\]]*\]", "", s)

    # Convert currency symbols
    s = re.sub(r"₹\s*([0-9,]+)", r"\1 rupees", s)

    # Convert 24h time ranges like 14:00-16:00 or 09:00–11:00
    def _range_repl(m: re.Match[str]) -> str:
        h1, m1, h2, m2 = map(int, m.groups())
        if 0 <= h1 <= 23 and 0 <= h2 <= 23:
            return f"{_hour_to_spoken(h1, m1)} to {_hour_to_spoken(h2, m2)}"
        return m.group(0)

    s = re.sub(r"\b(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})\b", _range_repl, s)

    # Convert single 24h times like 16:00
    def _single_repl(m: re.Match[str]) -> str:
        h, mi = int(m.group(1)), int(m.group(2))
        if 0 <= h <= 23 and 0 <= mi <= 59:
            return _hour_to_spoken(h, mi)
        return m.group(0)

    s = re.sub(r"\b(\d{1,2}):(\d{2})\b", _single_repl, s)

    # Natural expansions
    s = re.sub(r"\bSlot\s*#(\d+)\b", r"slot \1", s, flags=re.IGNORECASE)
    s = re.sub(r"#(\d+)\b", r"number \1", s)
    s = re.sub(r"\bdo_not_call\s*=\s*true\b", "do not call", s, flags=re.IGNORECASE)
    s = re.sub(r"\bDNC\b", "do not call", s)
    s = re.sub(r"\bWM\b", "washing machine", s)
    s = re.sub(r"\bMW\b", "microwave", s)
    s = re.sub(r"\bAC\b", "A C", s)
    s = re.sub(r"\bURGENT SAFETY NOTICE:\s*", "Urgent safety notice. ", s, flags=re.IGNORECASE)
    s = re.sub(r"\b1/2/3\b", "1, 2, or 3", s)

    # Clean repeated punctuation/spaces
    s = re.sub(r"\s*·\s*", ", ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


# Fix annotation cleanly without unused alias issues
def clean_spoken_text(text: str) -> str:
    return _normalize(text or "")
