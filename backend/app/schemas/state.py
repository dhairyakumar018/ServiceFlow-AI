from __future__ import annotations

from typing import Any, TypedDict


class AgentState(TypedDict, total=False):
    """Shared LangGraph state flowing across calling, validation, detail, RAG, decision, handoff, and persistence."""

    # Identity (always injected from trusted application state, never LLM)
    run_id: str
    thread_id: str
    event_id: str
    customer_id: int
    customer_name: str
    customer_language: str
    visit_id: int
    visit_appliance: str
    visit_date: str
    current_slot_id: int | None
    current_slot_label: str | None

    # Turn input
    input_type: str  # "start" | "keypad" | "text" | "no_answer" | "accept_slot"
    raw_input: str
    selected_slot_id: int | None
    initial_keypad_choice: str | None  # "confirm" | "cancel" | "reschedule" | None

    # IVR stage separation (backend-owned, never inferred solely from raw digit)
    ivr_state: str  # LANGUAGE_SELECTION | APPOINTMENT_SELECTION | DETAIL_COLLECTION | DECISION | CLOSING | ENDED | ERROR
    selected_language: str | None  # "en" | "hi" | None
    language_retry_count: int

    # Conversation & counters
    messages: list[dict[str, Any]]
    call_response: str | None
    retry_count: int
    clarification_count: int
    llm_retry_count: int

    # Structured outputs & RAG
    extracted_details: dict[str, Any] | None
    retrieved_documents: list[dict[str, Any]]
    rag_answer: dict[str, Any] | None

    # Routing flags
    route: str
    next_prompt: str
    current_node: str
    status: str  # active | awaiting_input | completed | retry_pending | handoff_pending | opted_out
    human_handoff: bool
    handoff_reason: str | None
    handoff_priority: str | None
    do_not_call: bool

    # Final decision & persistence
    decision: dict[str, Any] | None
    alternatives: list[dict[str, Any]]
    waitlist_offer: dict[str, Any] | None
    errors: list[str]
    persisted: bool
    safety_triggered: bool
    contradiction_detected: bool
    llm_mode: str
    trace_id: str | None
