from __future__ import annotations

from typing import Any

CALLING_OPENING_PROMPT = (
    "Hello, this is ServiceFlow. Press 1 to confirm tomorrow's visit, "
    "2 to cancel, 3 to reschedule."
)


def parse_keypad_response(raw_value: str) -> tuple[str, str]:
    """
    Validate keypad input for the calling agent.
    Returns (outcome, customer_reply).
    """
    val = (raw_value or "").strip()
    if val == "1":
        return (
            "confirm",
            "Thank you for confirming tomorrow's visit. Please share the appliance problem, "
            "a nearby address landmark, and your preferred time slot (Hindi or English).",
        )
    if val == "2":
        return (
            "cancel",
            "Understood. We are cancelling tomorrow's visit and freeing your technician slot "
            "for another waiting customer.",
        )
    if val == "3":
        return (
            "reschedule",
            "Sure, let's reschedule your visit. Please share the appliance problem (if changed), "
            "a nearby address landmark, and your preferred time window (Hindi or English).",
        )
    return (
        "invalid_key",
        f"Invalid choice '{val}'. Please press 1 to confirm tomorrow's visit, "
        "2 to cancel, or 3 to reschedule.",
    )


def format_no_answer_reply(retry_count: int, max_retries: int) -> str:
    if retry_count <= max_retries:
        return (
            f"No answer recorded (attempt {retry_count} of {max_retries}). "
            "We have kept your booking reserved and queued a retry call."
        )
    return (
        f"No answer after {retry_count} attempts. Your booking remains safely retained "
        "and has been routed to our team for human follow-up."
    )


def build_message(role: str, content: str, node: str, meta: dict[str, Any] | None = None) -> dict[str, Any]:
    msg: dict[str, Any] = {"role": role, "node": node, "content": content}
    if meta:
        msg["meta"] = meta
    return msg
