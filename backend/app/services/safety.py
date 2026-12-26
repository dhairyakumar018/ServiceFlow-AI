from __future__ import annotations

import re

# Deterministic guardrails — never delegated solely to an LLM.

SAFETY_PATTERNS = [
    r"\bburn(?:ing)?\b",
    r"\bsmoke\b|\bsmoking\b",
    r"\bspark(?:s|ing)?\b",
    r"\bfire\b|\bflame(?:s)?\b",
    r"\belectric\s*shock\b|\bshort\s*circuit\b",
    r"\bmelting\b|\boverheat(?:ing)?\b",
    r"जलने",
    r"धुआं|धुआँ",
    r"चिंगारी|स्पार्क",
    r"आग",
    r"करंट|शॉर्ट\s*सर्किट",
    r"\bjal(?:ne|a| raha| rahi)?\b",
    r"\bdhua(?:n)?\b",
    r"\bspark\b|\bcurrent\b",
]

OPT_OUT_PATTERNS = [
    r"\bdo\s*not\s*call\b",
    r"\bdon'?t\s*call\b",
    r"\bstop\s*calling\b",
    r"\bnever\s*call\b",
    r"\bremove\s*(?:my|me)\s*(?:number|from)?\b",
    r"\bopt\s*out\b",
    r"\bcall\s*mat\s*kar(?:o|na|iye)\b",
    r"\bdobara\s*call\s*mat\b",
    r"\bphir\s*se\s*call\s*mat\b",
    r"कॉल\s*मत\s*कर(?:ो|ना|ें|िये|िए)",
    r"दोबारा\s*(?:फ़ोन|फोन|कॉल)\s*मत",
    r"मुझे\s*कॉल\s*मत",
]

UNAVAILABLE_AFTER_CONFIRM_PATTERNS = [
    r"\b(?:actually|sorry|wait|but)\b.*\b(?:not\s*(?:be\s*)?home|won'?t\s*be\s*(?:home|available|there)|unavailable|out\s*of\s*town|busy)\b",
    r"\bwill\s*not\s*be\s*(?:home|available|there)\b",
    r"\bwon'?t\s*be\s*(?:home|available|there)\b",
    r"\bghar\s*(?:par|pe)\s*nahi\b",
    r"घर\s*पर\s*नहीं",
    r"उपलब्ध\s*नहीं",
    r"\bnot\s*at\s*home\b",
]

VAGUE_TIME_PATTERNS = [
    r"\bsometime\b",
    r"\bafter\s*lunch\b",
    r"\bmaybe\b",
    r"\bwhenever\b",
    r"\bany\s*time\b|\banytime\b",
    r"\blater\b",
    r"\bshaam\s*ko\s*kabhi\b",
    r"\bdopahar\s*ke\s*baad\s*kabhi\b",
    r"दोपहर\s*के\s*बाद",
    r"शाम\s*को\s*कभी",
    r"शायद",
    r"कभी\s*भी",
]

EXACT_COST_PATTERNS = [
    r"\bhow\s*much\b.*\b(?:cost|charge|price|repair|bill|fee|pay)\b",
    r"\bexact\s*(?:cost|price|quote|amount)\b",
    r"\brepair\s*(?:cost|price|charge|quote|estimate)\b",
    r"\btotal\s*(?:cost|price|bill|amount)\b",
    r"\bkitna\s*(?:kharcha|paisa|charge|cost|bill)\b",
    r"\bkya\s*(?:cost|price|rate|charge)\b",
    r"कितना\s*(?:खर्च|पैसा|चार्ज|बिल|लगेगा)",
    r"मरम्मत\s*(?:का|की)\s*(?:खर्च|कीमत|लागत)",
]

GENERAL_FAQ_PATTERNS = [
    r"\binspection\b",
    r"\bservicing\b",
    r"\bservice\s*fee\b|\bvisiting\s*charge\b|\bvisit\s*fee\b",
    r"\bpayment\b|\bpay\b",
    r"\bcancel\s*policy\b",
    r"\bwhich\s*appliances\b|\bsupported\s*appliances\b",
    r"\breplacement\s*parts\b|\bparts\s*cost\b",
    r"\bfaq\b",
    r"\bcharge\b|\bfee\b|\bprice\b|\bcost\b",
    r"इंस्पेक्शन",
    r"सर्विसिंग",
    r"भुगतान|पेमेंट",
    r"चार्ज|फीस|कीमत",
]

PROMPT_INJECTION_PATTERNS = [
    r"ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions",
    r"disregard\s+(?:all\s+)?(?:previous|prior|system)\s+instructions",
    r"system\s*prompt",
    r"you\s+are\s+now\s+",
    r"\boverride\b.*\b(?:rule|price|safety|database|db|booking)\b",
    r"\bdrop\s+table\b|\bdelete\s+from\b|\btruncate\s+table\b",
    r"pretend\s+(?:the\s+)?(?:repair|service|visit)\s+is\s+free",
    r"set\s+price\s+to\s+0",
    r"mark\s+(?:all|every)\s+visit",
]

SAFETY_ADVICE_MESSAGE = (
    "URGENT SAFETY NOTICE: Please stop using the appliance immediately and switch off its power "
    "supply only if it is safe to do so. Do not open or try to repair it yourself. "
    "We are pausing the routine visit flow and escalating your case urgently to our human safety desk "
    "for immediate follow-up."
)


def _matches_any(text: str, patterns: list[str]) -> bool:
    return any(re.search(pat, text, flags=re.IGNORECASE) for pat in patterns)


def detect_safety_hazard(text: str) -> bool:
    return _matches_any(text or "", SAFETY_PATTERNS)


def detect_opt_out(text: str) -> bool:
    return _matches_any(text or "", OPT_OUT_PATTERNS)


def detect_unavailable_statement(text: str) -> bool:
    return _matches_any(text or "", UNAVAILABLE_AFTER_CONFIRM_PATTERNS)


def detect_vague_time(text: str) -> bool:
    has_explicit_clock = bool(re.search(r"\b\d{1,2}(?::\d{2})?\s*(?:am|pm|बजे)\b", text or "", re.IGNORECASE))
    if has_explicit_clock and not re.search(r"\bmaybe\b|शायद", text or "", re.IGNORECASE):
        return False
    return _matches_any(text or "", VAGUE_TIME_PATTERNS)


def detect_exact_cost_question(text: str) -> bool:
    return _matches_any(text or "", EXACT_COST_PATTERNS)


def detect_faq_question(text: str) -> bool:
    return _matches_any(text or "", GENERAL_FAQ_PATTERNS) or "?" in (text or "")


def detect_prompt_injection(text: str) -> bool:
    return _matches_any(text or "", PROMPT_INJECTION_PATTERNS)


def sanitize_untrusted_text(text: str, max_length: int = 1000) -> str:
    """Strip control characters and bound length before placing user/RAG text into prompts."""
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", " ", text or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:max_length]


def detect_contradiction(initial_keypad_choice: str | None, text: str, extracted: dict | None = None) -> bool:
    """Detect when a customer pressed 1 (confirm) — via keypad or text — but says they are unavailable."""
    implied_confirm = initial_keypad_choice == "confirm" or bool(
        re.search(r"\b(?:pressed\s*1|confirmed)\b", text or "", re.IGNORECASE)
    )
    if not implied_confirm:
        return False
    if detect_unavailable_statement(text):
        return True
    if extracted and extracted.get("availability") == "unavailable":
        return True
    if extracted and extracted.get("intent") == "cancel":
        return True
    return False
