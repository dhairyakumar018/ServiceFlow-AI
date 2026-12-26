from __future__ import annotations

import re
from typing import Any

LANGUAGE_SELECTION_PROMPT = (
    "Hello! Welcome to ServiceFlow. For English, press one. "
    "हिंदी में बात करने के लिए दो दबाएँ।"
)

LANGUAGE_RETRY_PROMPT = (
    "Sorry, I didn't catch that. For English, press one or say English. "
    "हिंदी के लिए दो दबाएँ या हिंदी बोलें।"
)

ENGLISH_APPOINTMENT_PROMPT = (
    "Thank you. I'm calling to confirm your appliance repair appointment scheduled for tomorrow. "
    "Press 1 to confirm, 2 to cancel, or 3 to reschedule."
)

HINDI_APPOINTMENT_PROMPT = (
    "धन्यवाद। मैं आपकी कल की रिपेयर अपॉइंटमेंट कन्फर्म करने के लिए कॉल कर रही हूँ। "
    "कन्फर्म करने के लिए एक दबाएँ, कैंसिल करने के लिए दो और समय बदलने के लिए तीन दबाएँ।"
)

# Backwards-compatible alias for reference
CALLING_OPENING_PROMPT = LANGUAGE_SELECTION_PROMPT


def get_appointment_prompt(lang: str | None) -> str:
    return HINDI_APPOINTMENT_PROMPT if lang == "hi" else ENGLISH_APPOINTMENT_PROMPT


def parse_language_selection(input_type: str, raw_value: str) -> tuple[str | None, str]:
    """
    Strictly parse LANGUAGE_SELECTION context (NEVER maps 1->confirm or 2->cancel!).
    Returns (selected_language "en" | "hi" | None, customer_reply).
    """
    val = (raw_value or "").strip()
    lower = val.lower()

    if input_type == "keypad":
        if val == "1":
            return "en", ENGLISH_APPOINTMENT_PROMPT
        if val == "2":
            return "hi", HINDI_APPOINTMENT_PROMPT
        return None, LANGUAGE_RETRY_PROMPT

    # Spoken or typed language selection
    if re.search(r"\b(english|angrezi|one|first|1)\b|अंग्रेज़ी|अंग्रेजी|इंग्लिश|एक", lower, re.IGNORECASE):
        return "en", ENGLISH_APPOINTMENT_PROMPT
    if re.search(r"\b(hindi|hinglish|two|second|do|2)\b|हिंदी|हिन्दी|दो", lower, re.IGNORECASE):
        return "hi", HINDI_APPOINTMENT_PROMPT
    return None, LANGUAGE_RETRY_PROMPT


def parse_keypad_response(raw_value: str, lang: str | None = "en") -> tuple[str, str]:
    """
    Validate keypad input ONLY in APPOINTMENT_SELECTION context.
    Returns (outcome, customer_reply).
    """
    val = (raw_value or "").strip()
    is_hi = lang == "hi"
    if val == "1":
        if is_hi:
            return (
                "confirm",
                "धन्यवाद। आपके उपकरण में क्या समस्या आ रही है?",
            )
        return (
            "confirm",
            "Thank you for confirming tomorrow's visit. What problem are you experiencing with your appliance?",
        )
    if val == "2":
        if is_hi:
            return (
                "cancel",
                "समझ गया। हम आपकी कल की अपॉइंटमेंट कैंसिल कर रहे हैं और यह स्लॉट वेटलिस्ट ग्राहक के लिए उपलब्ध कर रहे हैं।",
            )
        return (
            "cancel",
            "Understood. We are cancelling tomorrow's visit and freeing your technician slot "
            "for another waiting customer.",
        )
    if val == "3":
        if is_hi:
            return (
                "reschedule",
                "ज़रूर, चलिए समय बदलते हैं। कृपया अपना पसंदीदा समय स्लॉट बताइए।",
            )
        return (
            "reschedule",
            "Sure, let's reschedule your visit. What preferred time window works best for you tomorrow?",
        )
    if is_hi:
        return (
            "invalid_key",
            f"गलत विकल्प '{val}'। कन्फर्म करने के लिए 1, कैंसिल करने के लिए 2, या समय बदलने के लिए 3 दबाएँ।",
        )
    return (
        "invalid_key",
        f"Invalid choice '{val}'. Please press 1 to confirm tomorrow's visit, "
        "2 to cancel, or 3 to reschedule.",
    )


def format_no_answer_reply(retry_count: int, max_retries: int, lang: str | None = "en") -> str:
    if lang == "hi":
        if retry_count <= max_retries:
            return (
                f"कोई जवाब नहीं मिला (प्रयास {retry_count}/{max_retries})। "
                "आपकी बुकिंग सुरक्षित रखी गई है और दोबारा कॉल शेड्यूल किया गया है।"
            )
        return (
            f"{retry_count} प्रयासों के बाद भी जवाब नहीं मिला। "
            "आपकी बुकिंग सुरक्षित है और केस हमारी टीम को सौंप दिया गया है।"
        )
    if retry_count <= max_retries:
        return (
            f"No answer recorded (attempt {retry_count} of {max_retries}). "
            "We have kept your booking reserved and queued a retry call."
        )
    return (
        f"No answer after {retry_count} attempts. Your booking remains safely retained "
        "and has been routed to our team for human follow-up."
    )


def format_landmark_question(lang: str | None) -> str:
    if lang == "hi":
        return "आपके घर के पास कोई पहचानने योग्य जगह या landmark है?"
    return "Could you tell me a nearby landmark for your address?"


def format_closing_note(decision_reply: str, lang: str | None) -> str:
    if lang == "hi":
        return f"{decision_reply} ServiceFlow से जुड़ने के लिए धन्यवाद। आपका दिन शुभ हो।"
    return f"{decision_reply} Thank you for choosing ServiceFlow. Have a great day!"


def build_message(role: str, content: str, node: str, meta: dict[str, Any] | None = None) -> dict[str, Any]:
    msg: dict[str, Any] = {"role": role, "node": node, "content": content}
    if meta:
        msg["meta"] = meta
    return msg
