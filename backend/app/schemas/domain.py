from __future__ import annotations

from datetime import date, datetime, time
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class Language(str, Enum):
    en = "en"
    hi = "hi"
    hi_en = "hi-en"


class Intent(str, Enum):
    confirm = "confirm"
    cancel = "cancel"
    reschedule = "reschedule"
    question = "question"
    opt_out = "opt_out"
    unknown = "unknown"


class Availability(str, Enum):
    available = "available"
    unavailable = "unavailable"
    unknown = "unknown"


class Urgency(str, Enum):
    normal = "normal"
    critical = "critical"


class Appliance(str, Enum):
    air_conditioner = "air_conditioner"
    refrigerator = "refrigerator"
    washing_machine = "washing_machine"
    microwave = "microwave"


class VisitStatus(str, Enum):
    scheduled = "scheduled"
    confirmed = "confirmed"
    cancelled = "cancelled"
    rescheduled = "rescheduled"
    reschedule_pending = "reschedule_pending"
    retry_pending = "retry_pending"
    handoff_pending = "handoff_pending"
    opted_out = "opted_out"


class ScheduleStatus(str, Enum):
    reserved = "reserved"
    confirmed = "confirmed"
    pending = "pending"
    released = "released"
    cancelled = "cancelled"


class WaitlistStatus(str, Enum):
    waiting = "waiting"
    offered = "offered"
    accepted = "accepted"
    declined = "declined"
    expired = "expired"


class HandoffStatus(str, Enum):
    open = "open"
    resolved = "resolved"


class HandoffPriority(str, Enum):
    low = "low"
    normal = "normal"
    high = "high"
    critical = "critical"


class DecisionCode(str, Enum):
    CONFIRM_VISIT = "CONFIRM_VISIT"
    CANCEL_VISIT = "CANCEL_VISIT"
    RESCHEDULE_VISIT = "RESCHEDULE_VISIT"
    OFFER_ALTERNATIVES = "OFFER_ALTERNATIVES"
    FILL_FROM_WAITLIST = "FILL_FROM_WAITLIST"
    RETRY_CALL = "RETRY_CALL"
    RETAIN_PENDING_NO_ANSWER = "RETAIN_PENDING_NO_ANSWER"
    OPT_OUT_SUPPRESSED = "OPT_OUT_SUPPRESSED"
    REQUEST_CLARIFICATION = "REQUEST_CLARIFICATION"
    ANSWER_FAQ = "ANSWER_FAQ"
    ESCALATE_SAFETY = "ESCALATE_SAFETY"
    ESCALATE_UNKNOWN_PRICE = "ESCALATE_UNKNOWN_PRICE"
    ESCALATE_HUMAN = "ESCALATE_HUMAN"
    AWAIT_CUSTOMER_INPUT = "AWAIT_CUSTOMER_INPUT"


class PreferredSlot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: str | None = Field(
        default=None,
        description="24-hour HH:MM start time if explicitly provided, else null.",
    )
    end: str | None = Field(
        default=None,
        description="24-hour HH:MM end time if explicitly provided, else null.",
    )
    flexible: bool = False

    @field_validator("start", "end")
    @classmethod
    def validate_hhmm(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            return None
        parts = v.split(":")
        if len(parts) != 2:
            raise ValueError(f"Expected HH:MM time format, got {v!r}")
        hour, minute = int(parts[0]), int(parts[1])
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            raise ValueError(f"Time out of range: {v!r}")
        return f"{hour:02d}:{minute:02d}"


class ExtractedDetails(BaseModel):
    """Canonical structured output matching data/training_examples.jsonl."""

    model_config = ConfigDict(extra="forbid")

    language: Language = Language.en
    intent: Intent = Intent.unknown
    appliance: Appliance | None = None
    problem: str | None = None
    landmark: str | None = None
    preferred_slot: PreferredSlot | None = None
    availability: Availability = Availability.unknown
    urgency: Urgency = Urgency.normal
    requires_clarification: bool = False
    do_not_call: bool = False
    human_handoff: bool = False

    @field_validator("appliance", mode="before")
    @classmethod
    def normalize_appliance_label(cls, v: Any) -> Any:
        if v is None or isinstance(v, Appliance):
            return v
        raw = str(v).strip().lower()
        if not raw or raw in ("null", "none"):
            return None
        mapping = {
            "ac": "air_conditioner",
            "air conditioner": "air_conditioner",
            "air_conditioner": "air_conditioner",
            "एसी": "air_conditioner",
            "एयर कंडीशनर": "air_conditioner",
            "fridge": "refrigerator",
            "freezer": "refrigerator",
            "refrigerator": "refrigerator",
            "फ्रिज": "refrigerator",
            "रेफ्रिजरेटर": "refrigerator",
            "washing machine": "washing_machine",
            "washing_machine": "washing_machine",
            "washer": "washing_machine",
            "वॉशिंग मशीन": "washing_machine",
            "वाशिंग मशीन": "washing_machine",
            "microwave": "microwave",
            "oven": "microwave",
            "माइक्रोवेव": "microwave",
        }
        return mapping.get(raw, v)


class RetrievedDocument(BaseModel):
    source_id: str
    content: str
    score: float
    metadata: dict[str, Any] = Field(default_factory=dict)


class RAGAnswer(BaseModel):
    supported: bool
    answer: str
    known_fee_note: str | None = None
    source_ids: list[str] = Field(default_factory=list)
    documents: list[RetrievedDocument] = Field(default_factory=list)
    requires_handoff: bool = False
    reason: str


class AlternativeSlot(BaseModel):
    slot_id: int
    technician_id: int
    technician_name: str
    visit_date: date
    start_time: time
    end_time: time


class WaitlistOffer(BaseModel):
    waitlist_id: int
    customer_id: int
    customer_name: str
    appliance: str
    priority: int
    slot_id: int
    status: str


class DecisionResult(BaseModel):
    visit_id: int
    decision: DecisionCode
    technician_id: int | None = None
    previous_slot: str | None = None
    new_slot: str | None = None
    reason: str = Field(..., min_length=5, max_length=240)
    human_handoff: bool = False
    handoff_priority: HandoffPriority | None = None
    alternatives: list[AlternativeSlot] = Field(default_factory=list)
    waitlist_offer: WaitlistOffer | None = None


# ---- API Request / Response DTOs ----


class StartRunRequest(BaseModel):
    visit_id: int
    event_id: str | None = Field(default=None, max_length=128)


class SubmitResponseRequest(BaseModel):
    event_id: str = Field(..., min_length=1, max_length=128)
    input_type: Literal["keypad", "text", "no_answer", "accept_slot", "accept_waitlist"]
    value: str = Field(default="", max_length=1000)
    slot_id: int | None = None
    waitlist_id: int | None = None


class ResumeRunRequest(BaseModel):
    note: str = Field(default="", max_length=500)


class ResolveHandoffRequest(BaseModel):
    resolution_note: str = Field(..., min_length=3, max_length=1000)
    action: Literal["resolved", "cancelled", "rescheduled", "confirmed"] = "resolved"
    new_slot_id: int | None = None


class KnowledgeQueryRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=500)
    top_k: int = Field(default=3, ge=1, le=7)


class WaitlistRespondRequest(BaseModel):
    event_id: str = Field(..., min_length=1, max_length=128)
    accepted: bool


class RunStateResponse(BaseModel):
    run_id: str
    thread_id: str
    visit_id: int
    customer_id: int
    customer_name: str
    status: str
    current_node: str
    ivr_state: str = "LANGUAGE_SELECTION"
    selected_language: str | None = None
    next_prompt: str
    retry_count: int
    clarification_count: int
    extracted_details: dict[str, Any] | None = None
    retrieved_documents: list[dict[str, Any]] = Field(default_factory=list)
    decision: dict[str, Any] | None = None
    alternatives: list[dict[str, Any]] = Field(default_factory=list)
    waitlist_offer: dict[str, Any] | None = None
    human_handoff: bool = False
    handoff_reason: str | None = None
    do_not_call: bool = False
    messages: list[dict[str, Any]] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    duplicate_event: bool = False
    llm_mode: str = "mock"
    trace_id: str | None = None
    trace_url: str | None = None
