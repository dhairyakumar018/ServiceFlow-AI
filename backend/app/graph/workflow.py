from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from backend.app.agents.calling_agent import (
    CALLING_OPENING_PROMPT,
    LANGUAGE_SELECTION_PROMPT,
    build_message,
    format_closing_note,
    format_landmark_question,
    format_no_answer_reply,
    get_appointment_prompt,
    parse_keypad_response,
    parse_language_selection,
)
from backend.app.agents.decision_agent import execute_decision
from backend.app.agents.detail_agent import extract_details_with_retries
from backend.app.config import get_settings
from backend.app.rag.knowledge_base import FAQKnowledgeBase, knowledge_base as default_kb
from backend.app.schemas.domain import DecisionCode, HandoffPriority
from backend.app.schemas.state import AgentState
from backend.app.services.safety import (
    SAFETY_ADVICE_MESSAGE,
    detect_opt_out,
    detect_prompt_injection,
    detect_safety_hazard,
)
from backend.app.services.scheduling import (
    create_handoff_case,
    persist_opt_out,
    queue_outbox_event,
    record_call_response,
    record_no_answer_attempt,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _append_msg(state: AgentState, role: str, content: str, node: str, meta: dict | None = None) -> list[dict[str, Any]]:
    msgs = list(state.get("messages") or [])
    msgs.append(build_message(role=role, content=content, node=node, meta=meta))
    return msgs


def build_serviceflow_graph(
    db: Session,
    *,
    kb: FAQKnowledgeBase | None = None,
    llm_override: Any = None,
    force_llm_mode: str | None = None,
    checkpointer: Any = None,
):
    """
    Build and compile the real LangGraph StateGraph for ServiceFlow AI.

    Deterministic DB writes happen strictly inside `decision`, `retry`, `opt_out`, `handoff`,
    and `persist` nodes using the injected SQLAlchemy Session — never directly from LLM output.
    """
    settings = get_settings()
    active_kb = kb or default_kb

    def route_entry(state: AgentState) -> str:
        if state.get("input_type") == "start":
            return "calling"
        return "validation"

    def calling_node(state: AgentState) -> dict[str, Any]:
        # Suppress outbound calls if customer has already opted out
        if state.get("do_not_call"):
            reply = "Customer has opted out (do_not_call=true). Outbound call suppressed; existing booking unchanged."
            return {
                "current_node": "calling",
                "ivr_state": "ENDED",
                "status": "opted_out",
                "route": "opt_out",
                "next_prompt": reply,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": DecisionCode.OPT_OUT_SUPPRESSED.value,
                    "reason": "Call suppressed because customer previously opted out.",
                    "human_handoff": False,
                },
                "messages": _append_msg(state, "system", reply, "calling"),
            }
        return {
            "current_node": "calling",
            "ivr_state": "LANGUAGE_SELECTION",
            "selected_language": None,
            "language_retry_count": 0,
            "status": "awaiting_input",
            "route": "await",
            "next_prompt": LANGUAGE_SELECTION_PROMPT,
            "messages": _append_msg(state, "assistant", LANGUAGE_SELECTION_PROMPT, "calling"),
        }

    def route_after_calling(state: AgentState) -> str:
        if state.get("route") == "opt_out":
            return "persist"
        return "persist"

    def validation_node(state: AgentState) -> dict[str, Any]:
        input_type = state.get("input_type", "text")
        raw = (state.get("raw_input") or "").strip()
        event_id = state["event_id"]
        attempt = int(state.get("retry_count", 0)) + 1
        ivr_state = state.get("ivr_state") or "APPOINTMENT_SELECTION"
        selected_lang = state.get("selected_language")

        if state.get("do_not_call"):
            reply = "Calls are suppressed for this customer due to opt-out preference."
            return {
                "current_node": "validation",
                "ivr_state": "ENDED",
                "route": "opt_out_done",
                "status": "opted_out",
                "next_prompt": reply,
                "messages": _append_msg(state, "system", reply, "validation"),
            }

        # SAFETY & OPT-OUT ALWAYS TAKE PRIORITY AT ANY IVR STAGE (even LANGUAGE_SELECTION)
        if input_type == "text" and raw:
            if detect_safety_hazard(raw):
                record_call_response(
                    db, visit_id=state["visit_id"], run_id=state["run_id"],
                    event_id=event_id, attempt=attempt, input_type="text",
                    response=raw, outcome="safety_hazard",
                )
                return {
                    "current_node": "validation",
                    "ivr_state": "DECISION",
                    "call_response": "safety_hazard",
                    "safety_triggered": True,
                    "human_handoff": True,
                    "handoff_priority": HandoffPriority.critical.value,
                    "handoff_reason": "Urgent safety hazard reported (burning smell / smoke / spark).",
                    "route": "detail",
                    "messages": _append_msg(state, "user", raw, "validation"),
                }
            if detect_opt_out(raw):
                record_call_response(
                    db, visit_id=state["visit_id"], run_id=state["run_id"],
                    event_id=event_id, attempt=attempt, input_type="text",
                    response=raw, outcome="opt_out",
                )
                return {
                    "current_node": "validation",
                    "ivr_state": "ENDED",
                    "call_response": "opt_out",
                    "do_not_call": True,
                    "route": "opt_out",
                    "messages": _append_msg(state, "user", raw, "validation"),
                }
            if detect_prompt_injection(raw):
                record_call_response(
                    db, visit_id=state["visit_id"], run_id=state["run_id"],
                    event_id=event_id, attempt=attempt, input_type="text",
                    response=raw, outcome="prompt_injection",
                )
                return {
                    "current_node": "validation",
                    "ivr_state": "ENDED",
                    "call_response": "prompt_injection",
                    "human_handoff": True,
                    "handoff_priority": HandoffPriority.high.value,
                    "handoff_reason": "Potential prompt injection detected; refused rule override and escalated.",
                    "route": "handoff",
                    "next_prompt": (
                        "I cannot change system pricing, safety, or scheduling rules from a message. "
                        "I have routed your request to a human agent."
                    ),
                    "messages": _append_msg(state, "user", raw, "validation"),
                }

        # STAGE 1: LANGUAGE_SELECTION — 1=English, 2=Hindi (NEVER confirms/cancels appointments!)
        if ivr_state == "LANGUAGE_SELECTION" and input_type in ("keypad", "text", "no_answer"):
            if input_type == "no_answer":
                record_call_response(
                    db, visit_id=state["visit_id"], run_id=state["run_id"],
                    event_id=event_id, attempt=attempt, input_type="no_answer",
                    response="NO_ANSWER", outcome="no_answer",
                )
                return {
                    "current_node": "validation",
                    "ivr_state": "LANGUAGE_SELECTION",
                    "call_response": "no_answer",
                    "route": "retry",
                    "messages": _append_msg(state, "system", "[No answer during language selection]", "validation"),
                }

            chosen_lang, lang_reply = parse_language_selection(input_type, raw)
            record_call_response(
                db, visit_id=state["visit_id"], run_id=state["run_id"],
                event_id=event_id, attempt=attempt, input_type=input_type,
                response=raw or "(empty)",
                outcome=f"language_{chosen_lang}" if chosen_lang else "language_invalid",
            )
            user_label = f"Pressed {raw}" if input_type == "keypad" else raw
            msgs = _append_msg(state, "user", user_label, "validation")

            if chosen_lang in ("en", "hi"):
                return {
                    "current_node": "validation",
                    "ivr_state": "APPOINTMENT_SELECTION",
                    "selected_language": chosen_lang,
                    "customer_language": chosen_lang,
                    "call_response": f"lang:{chosen_lang}",
                    "status": "awaiting_input",
                    "route": "persist",
                    "next_prompt": lang_reply,
                    "messages": msgs + [build_message("assistant", lang_reply, "calling")],
                }

            lang_retries = int(state.get("language_retry_count", 0)) + 1
            if lang_retries > settings.max_call_retries:
                reason = f"Language selection failed after {lang_retries} attempts; retaining booking and routing to human."
                reply = (
                    "We could not select a language after multiple tries. Keeping your booking safe "
                    "and routing to our support team."
                )
                return {
                    "current_node": "validation",
                    "ivr_state": "ENDED",
                    "language_retry_count": lang_retries,
                    "human_handoff": True,
                    "handoff_reason": reason,
                    "handoff_priority": HandoffPriority.normal.value,
                    "next_prompt": reply,
                    "decision": {
                        "visit_id": state["visit_id"],
                        "decision": DecisionCode.ESCALATE_HUMAN.value,
                        "reason": reason,
                        "human_handoff": True,
                    },
                    "route": "handoff",
                    "messages": msgs + [build_message("assistant", reply, "retry")],
                }

            return {
                "current_node": "validation",
                "ivr_state": "LANGUAGE_SELECTION",
                "language_retry_count": lang_retries,
                "status": "awaiting_input",
                "next_prompt": lang_reply,
                "route": "persist",
                "messages": msgs + [build_message("assistant", lang_reply, "retry")],
            }

        # Accept explicitly chosen slot from Case 5 alternative offers
        if input_type == "accept_slot":
            record_call_response(
                db,
                visit_id=state["visit_id"],
                run_id=state["run_id"],
                event_id=event_id,
                attempt=attempt,
                input_type=input_type,
                response=f"accept_slot:{state.get('selected_slot_id')}",
                outcome="reschedule",
            )
            return {
                "current_node": "validation",
                "call_response": "accept_slot",
                "route": "decision",
                "extracted_details": {
                    **(state.get("extracted_details") or {}),
                    "intent": "reschedule",
                    "requires_clarification": False,
                },
                "messages": _append_msg(
                    state,
                    "user",
                    f"Selected alternative slot #{state.get('selected_slot_id')}",
                    "validation",
                ),
            }

        # Case 2: No answer
        if input_type == "no_answer":
            record_call_response(
                db,
                visit_id=state["visit_id"],
                run_id=state["run_id"],
                event_id=event_id,
                attempt=attempt,
                input_type="no_answer",
                response="NO_ANSWER",
                outcome="no_answer",
            )
            return {
                "current_node": "validation",
                "call_response": "no_answer",
                "route": "retry",
                "messages": _append_msg(state, "system", "[No answer from customer]", "validation"),
            }

        # Keypad response (1 / 2 / 3 / invalid like 7) — ONLY inside APPOINTMENT_SELECTION context
        if input_type == "keypad":
            outcome, reply = parse_keypad_response(raw, lang=selected_lang)
            record_call_response(
                db,
                visit_id=state["visit_id"],
                run_id=state["run_id"],
                event_id=event_id,
                attempt=attempt,
                input_type="keypad",
                response=raw or "(empty)",
                outcome=outcome,
            )
            msgs = _append_msg(state, "user", f"Pressed {raw}", "validation")
            if outcome == "invalid_key":
                return {
                    "current_node": "validation",
                    "ivr_state": "APPOINTMENT_SELECTION",
                    "call_response": f"invalid:{raw}",
                    "route": "retry",
                    "next_prompt": reply,
                    "messages": msgs,
                }
            if outcome == "cancel":
                return {
                    "current_node": "validation",
                    "ivr_state": "DECISION",
                    "call_response": "cancel",
                    "initial_keypad_choice": "cancel",
                    "route": "decision",
                    "next_prompt": reply,
                    "messages": msgs + [build_message("assistant", reply, "validation")],
                }
            # 1 (confirm) or 3 (reschedule) -> move cleanly to DETAIL_COLLECTION
            return {
                "current_node": "validation",
                "ivr_state": "DETAIL_COLLECTION",
                "call_response": outcome,
                "initial_keypad_choice": outcome,
                "route": "await_details",
                "status": "awaiting_input",
                "next_prompt": reply,
                "messages": msgs + [build_message("assistant", reply, "calling")],
            }

        # Free text response (Hindi / English / Hinglish)
        record_call_response(
            db,
            visit_id=state["visit_id"],
            run_id=state["run_id"],
            event_id=event_id,
            attempt=attempt,
            input_type="text",
            response=raw,
            outcome="text_received",
        )
        msgs = _append_msg(state, "user", raw, "validation")

        return {
            "current_node": "validation",
            "call_response": "text",
            "route": "detail",
            "messages": msgs,
        }

    def route_after_validation(state: AgentState) -> str:
        r = state.get("route", "persist")
        if r == "detail":
            return "detail"
        if r == "decision":
            return "decision"
        if r == "retry":
            return "retry"
        if r == "opt_out":
            return "opt_out"
        if r == "handoff":
            return "handoff"
        return "persist"

    def retry_node(state: AgentState) -> dict[str, Any]:
        call_resp = state.get("call_response") or ""
        if call_resp == "no_answer":
            res = record_no_answer_attempt(
                db,
                visit_id=state["visit_id"],
                max_retries=settings.max_call_retries,
            )
            new_retry = int(state.get("retry_count", 0)) + 1
            reply = format_no_answer_reply(new_retry, settings.max_call_retries, lang=state.get("selected_language"))
            status = "handoff_pending" if res.human_handoff else "retry_pending"
            return {
                "current_node": "retry",
                "ivr_state": "ENDED",
                "retry_count": new_retry,
                "status": status,
                "next_prompt": reply,
                "decision": res.model_dump(mode="json"),
                "human_handoff": res.human_handoff,
                "handoff_reason": res.reason if res.human_handoff else None,
                "handoff_priority": res.handoff_priority.value if res.handoff_priority else None,
                "route": "handoff" if res.human_handoff else "persist",
                "messages": _append_msg(state, "assistant", reply, "retry"),
            }

        # Invalid keypad input (Case 1: pressed 7)
        new_retry = int(state.get("retry_count", 0)) + 1
        if new_retry > settings.max_call_retries:
            reason = f"Invalid keypad input repeated {new_retry} times (max {settings.max_call_retries}); escalated to human."
            reply = "Too many invalid keypad inputs. Retaining your current booking and connecting you to a human agent."
            return {
                "current_node": "retry",
                "retry_count": new_retry,
                "status": "handoff_pending",
                "next_prompt": reply,
                "human_handoff": True,
                "handoff_reason": reason,
                "handoff_priority": HandoffPriority.normal.value,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": DecisionCode.ESCALATE_HUMAN.value,
                    "reason": reason,
                    "human_handoff": True,
                },
                "route": "handoff",
                "messages": _append_msg(state, "assistant", reply, "retry"),
            }

        reply = state.get("next_prompt") or CALLING_OPENING_PROMPT
        reason = f"Invalid keypad input logged ({call_resp}); retry {new_retry}/{settings.max_call_retries} requested."
        return {
            "current_node": "retry",
            "retry_count": new_retry,
            "status": "awaiting_input",
            "next_prompt": reply,
            "decision": {
                "visit_id": state["visit_id"],
                "decision": DecisionCode.RETRY_CALL.value,
                "reason": reason,
                "human_handoff": False,
            },
            "route": "persist",
            "messages": _append_msg(state, "assistant", reply, "retry"),
        }

    def route_after_retry(state: AgentState) -> str:
        return "handoff" if state.get("route") == "handoff" else "persist"

    def opt_out_node(state: AgentState) -> dict[str, Any]:
        res = persist_opt_out(db, visit_id=state["visit_id"])
        reply = (
            "Your preference has been saved: we will not call you again. "
            "Note that opting out does not automatically cancel your existing booking. "
            "Please reach out if you would like to cancel or reschedule."
        )
        return {
            "current_node": "opt_out",
            "ivr_state": "ENDED",
            "do_not_call": True,
            "status": "opted_out",
            "next_prompt": reply,
            "decision": res.model_dump(mode="json"),
            "human_handoff": False,
            "route": "persist",
            "messages": _append_msg(state, "assistant", reply, "opt_out"),
        }

    def detail_node(state: AgentState) -> dict[str, Any]:
        raw = state.get("raw_input") or ""
        extracted, flags, meta = extract_details_with_retries(
            raw,
            visit_date=state["visit_date"],
            initial_keypad_choice=state.get("initial_keypad_choice"),
            llm_override=llm_override,
            force_mode=force_llm_mode,
        )
        errors = list(state.get("errors") or [])
        if meta.get("error"):
            errors.append(meta["error"])

        # Carry forward non-null fields from previous turns while preferring new explicit values
        prev = state.get("extracted_details") or {}
        merged = extracted.model_dump(mode="json")
        for field in ("appliance", "problem", "landmark"):
            if merged.get(field) is None and prev.get(field) is not None:
                merged[field] = prev[field]
        # Never let LLM overwrite trusted visit_appliance when missing
        if merged.get("appliance") is None:
            merged["appliance"] = state.get("visit_appliance")

        # Determine routing priority deterministically
        if flags["safety_triggered"]:
            route = "safety_handoff"
        elif flags["opt_out_triggered"]:
            route = "opt_out"
        elif flags["prompt_injection_detected"] or (meta.get("failed_validation") and merged.get("human_handoff")):
            route = "handoff"
        elif flags["contradiction_detected"]:
            route = "clarify_contradiction"
        elif flags["exact_cost_detected"]:
            route = "rag"
        elif flags["vague_time_detected"]:
            route = "clarify_time"
        elif merged.get("intent") == "question" or flags["faq_detected"]:
            route = "rag"
        elif merged.get("intent") in ("cancel", "reschedule", "confirm"):
            route = "decision"
        elif (
            state.get("initial_keypad_choice") == "confirm"
            and merged.get("availability") != "unavailable"
            and merged.get("problem")
            and not merged.get("landmark")
        ):
            route = "clarify_landmark"
        elif state.get("initial_keypad_choice") == "confirm" and merged.get("availability") != "unavailable":
            merged["intent"] = "confirm"
            route = "decision"
        elif state.get("initial_keypad_choice") == "reschedule" and merged.get("preferred_slot"):
            merged["intent"] = "reschedule"
            route = "decision"
        elif merged.get("requires_clarification"):
            route = "clarify_general"
        else:
            route = "clarify_general"

        return {
            "current_node": "detail",
            "extracted_details": merged,
            "safety_triggered": flags["safety_triggered"] or bool(state.get("safety_triggered")),
            "contradiction_detected": flags["contradiction_detected"],
            "llm_retry_count": int(meta.get("attempts", 1)),
            "llm_mode": meta.get("llm_mode", settings.effective_llm_mode),
            "errors": errors,
            "route": route,
        }

    def safety_check_node(state: AgentState) -> dict[str, Any]:
        route = state.get("route", "clarify_general")
        if route == "safety_handoff":
            reason = "CRITICAL: Burning smell/electrical hazard reported; routine flow stopped, urgent human escalation."
            return {
                "current_node": "safety_check",
                "human_handoff": True,
                "handoff_reason": reason,
                "handoff_priority": HandoffPriority.critical.value,
                "next_prompt": SAFETY_ADVICE_MESSAGE,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": DecisionCode.ESCALATE_SAFETY.value,
                    "reason": reason,
                    "human_handoff": True,
                    "handoff_priority": HandoffPriority.critical.value,
                },
                "route": "handoff",
                "messages": _append_msg(state, "assistant", SAFETY_ADVICE_MESSAGE, "safety_check"),
            }
        if route == "handoff" and not state.get("handoff_reason"):
            reason = "Model extraction failed validation after bounded retries; escalated to human agent."
            reply = "I could not reliably understand your message after retrying. Escalating to a human agent so nothing is booked incorrectly."
            return {
                "current_node": "safety_check",
                "human_handoff": True,
                "handoff_reason": reason,
                "handoff_priority": HandoffPriority.normal.value,
                "next_prompt": reply,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": DecisionCode.ESCALATE_HUMAN.value,
                    "reason": reason,
                    "human_handoff": True,
                    "handoff_priority": HandoffPriority.normal.value,
                },
                "route": "handoff",
                "messages": _append_msg(state, "assistant", reply, "safety_check"),
            }
        return {"current_node": "safety_check", "route": route}

    def route_after_safety(state: AgentState) -> str:
        r = state.get("route", "clarify_general")
        if r == "handoff":
            return "handoff"
        if r == "opt_out":
            return "opt_out"
        if r == "rag":
            return "rag"
        if r == "decision":
            return "decision"
        return "clarify"

    def rag_node(state: AgentState) -> dict[str, Any]:
        query = state.get("raw_input") or ""
        rag_ans = active_kb.answer_query(
            query,
            top_k=3,
            appliance=state.get("visit_appliance"),
        )
        docs_json = [d.model_dump(mode="json") for d in rag_ans.documents]
        msgs = _append_msg(state, "assistant", rag_ans.answer, "rag", meta={"source_ids": rag_ans.source_ids})

        if rag_ans.requires_handoff:
            dec_code = (
                DecisionCode.ESCALATE_UNKNOWN_PRICE
                if "repair cost" in rag_ans.reason.lower()
                else DecisionCode.ESCALATE_HUMAN
            )
            return {
                "current_node": "rag",
                "retrieved_documents": docs_json,
                "rag_answer": rag_ans.model_dump(mode="json"),
                "human_handoff": True,
                "handoff_reason": rag_ans.reason,
                "handoff_priority": HandoffPriority.normal.value,
                "next_prompt": rag_ans.answer,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": dec_code.value,
                    "reason": rag_ans.reason,
                    "human_handoff": True,
                    "handoff_priority": HandoffPriority.normal.value,
                },
                "route": "handoff",
                "messages": msgs,
            }

        return {
            "current_node": "rag",
            "retrieved_documents": docs_json,
            "rag_answer": rag_ans.model_dump(mode="json"),
            "status": "awaiting_input",
            "next_prompt": rag_ans.answer + " Would you like to confirm, cancel, or reschedule tomorrow's visit?",
            "decision": {
                "visit_id": state["visit_id"],
                "decision": DecisionCode.ANSWER_FAQ.value,
                "reason": rag_ans.reason,
                "human_handoff": False,
            },
            "route": "persist",
            "messages": msgs,
        }

    def route_after_rag(state: AgentState) -> str:
        return "handoff" if state.get("route") == "handoff" else "persist"

    def clarify_node(state: AgentState) -> dict[str, Any]:
        clar_count = int(state.get("clarification_count", 0)) + 1
        r = state.get("route", "clarify_general")

        if clar_count > settings.max_clarifications:
            reason = f"Details remained unclear after {clar_count} clarification attempts; escalated to human."
            reply = "I'm still unsure how you'd like to proceed. Retaining your current booking and connecting you to a human agent."
            return {
                "current_node": "clarify",
                "clarification_count": clar_count,
                "human_handoff": True,
                "handoff_reason": reason,
                "handoff_priority": HandoffPriority.normal.value,
                "next_prompt": reply,
                "decision": {
                    "visit_id": state["visit_id"],
                    "decision": DecisionCode.ESCALATE_HUMAN.value,
                    "reason": reason,
                    "human_handoff": True,
                },
                "route": "handoff",
                "messages": _append_msg(state, "assistant", reply, "clarify"),
            }

        if r == "clarify_landmark":
            reply = format_landmark_question(state.get("selected_language"))
            reason = "Appliance problem captured; asking customer for a nearby address landmark."
        elif r == "clarify_contradiction":
            reply = (
                "You pressed 1 to confirm earlier, but mentioned you will not be home. "
                "We have NOT confirmed the visit yet. Would you like to cancel or reschedule?"
            )
            reason = "Contradiction detected (pressed 1 then unavailable); asked customer to clarify cancel vs reschedule."
        elif r == "clarify_time":
            reply = (
                "Thanks! To avoid guessing the wrong slot, please share a specific time window "
                "(our windows are 09:00-11:00, 11:00-13:00, 14:00-16:00, or 16:00-18:00)."
            )
            reason = "Vague time phrase received; asked customer for an explicit acceptable time window."
        else:
            reply = (
                "Could you please clarify the appliance problem, a nearby landmark, and whether you want "
                "to confirm, cancel, or reschedule (with a specific time window)?"
            )
            reason = "Insufficient structured details; requested clarification without changing booking."

        return {
            "current_node": "clarify",
            "ivr_state": "DETAIL_COLLECTION",
            "clarification_count": clar_count,
            "status": "awaiting_input",
            "next_prompt": reply,
            "decision": {
                "visit_id": state["visit_id"],
                "decision": DecisionCode.REQUEST_CLARIFICATION.value,
                "reason": reason,
                "human_handoff": False,
            },
            "route": "persist",
            "messages": _append_msg(state, "assistant", reply, "clarify"),
        }

    def route_after_clarify(state: AgentState) -> str:
        return "handoff" if state.get("route") == "handoff" else "persist"

    def decision_node(state: AgentState) -> dict[str, Any]:
        extracted = state.get("extracted_details") or {}
        if state.get("call_response") == "cancel":
            intent = "cancel"
        elif state.get("call_response") == "accept_slot":
            intent = "reschedule"
        else:
            intent = extracted.get("intent") or state.get("initial_keypad_choice") or "unknown"

        res = execute_decision(
            db,
            visit_id=state["visit_id"],
            intent=intent,
            extracted=extracted,
            selected_slot_id=state.get("selected_slot_id"),
            problem=extracted.get("problem"),
            landmark=extracted.get("landmark"),
        )
        res_dict = res.model_dump(mode="json")
        alts = [a.model_dump(mode="json") for a in res.alternatives]
        wl_offer = res.waitlist_offer.model_dump(mode="json") if res.waitlist_offer else None

        if res.decision == DecisionCode.OFFER_ALTERNATIVES:
            status = "awaiting_input"
            if alts:
                alt_text = ", ".join(
                    f"Slot #{a['slot_id']} ({a['technician_name']} {a['start_time'][:5]}-{a['end_time'][:5]})"
                    for a in alts[:3]
                )
                reply = f"{res.reason} Available options: {alt_text}. Please select one to confirm."
            else:
                reply = res.reason
        elif res.human_handoff:
            status = "handoff_pending"
            reply = f"{res.reason} Routing to our human scheduling team."
        else:
            status = "completed"
            reply = format_closing_note(res.reason, state.get("selected_language"))
            if wl_offer:
                reply += f" (Waitlist offer sent to {wl_offer['customer_name']}; awaiting acceptance.)"

        return {
            "current_node": "decision_agent",
            "ivr_state": "DETAIL_COLLECTION" if res.decision == DecisionCode.OFFER_ALTERNATIVES else "ENDED",
            "status": status,
            "next_prompt": reply,
            "decision": res_dict,
            "alternatives": alts,
            "waitlist_offer": wl_offer,
            "human_handoff": res.human_handoff,
            "handoff_reason": res.reason if res.human_handoff else None,
            "handoff_priority": res.handoff_priority.value if res.handoff_priority else None,
            "route": "handoff" if res.human_handoff else "persist",
            "messages": _append_msg(state, "assistant", reply, "decision"),
        }

    def route_after_decision(state: AgentState) -> str:
        return "handoff" if state.get("route") == "handoff" else "persist"

    def handoff_node(state: AgentState) -> dict[str, Any]:
        reason = state.get("handoff_reason") or "Escalated for human review."
        priority = state.get("handoff_priority") or HandoffPriority.normal.value
        case = create_handoff_case(
            db,
            visit_id=state["visit_id"],
            run_id=state["run_id"],
            event_id=f"{state['event_id']}:handoff",
            reason=reason,
            priority=priority,
        )
        decision = dict(state.get("decision") or {})
        decision.setdefault("visit_id", state["visit_id"])
        decision.setdefault("decision", DecisionCode.ESCALATE_HUMAN.value)
        decision["reason"] = reason
        decision["human_handoff"] = True
        decision["handoff_priority"] = priority
        decision["handoff_case_id"] = case.id

        return {
            "current_node": "handoff",
            "ivr_state": "ENDED",
            "status": "handoff_pending",
            "human_handoff": True,
            "handoff_reason": reason,
            "handoff_priority": priority,
            "decision": decision,
        }

    def persist_node(state: AgentState) -> dict[str, Any]:
        """Write idempotent outbox events inside the PostgreSQL transaction for reliable MongoDB sync."""
        run_id = state["run_id"]
        event_id = state["event_id"]
        ts = _now_iso()
        base = {
            "run_id": run_id,
            "thread_id": state["thread_id"],
            "event_id": event_id,
            "visit_id": state["visit_id"],
            "customer_id": state["customer_id"],
            "timestamp": ts,
            "llm_mode": state.get("llm_mode", settings.effective_llm_mode),
        }

        # 1. call_transcripts
        queue_outbox_event(
            db,
            event_key=f"{run_id}:{event_id}:transcript",
            event_type="transcript_updated",
            collection="call_transcripts",
            payload={
                **base,
                "messages": state.get("messages") or [],
                "status": state.get("status"),
                "current_node": state.get("current_node"),
            },
        )

        # 2. extracted_details (when present)
        if state.get("extracted_details"):
            queue_outbox_event(
                db,
                event_key=f"{run_id}:{event_id}:extracted",
                event_type="details_extracted",
                collection="extracted_details",
                payload={
                    **base,
                    "raw_input": state.get("raw_input", ""),
                    "extracted_details": state["extracted_details"],
                    "safety_triggered": bool(state.get("safety_triggered")),
                    "contradiction_detected": bool(state.get("contradiction_detected")),
                },
            )

        # 3. agent_decisions (authoritative doc supporting db.agent_decisions.find({human_handoff: true}))
        if state.get("decision"):
            dec = state["decision"]
            queue_outbox_event(
                db,
                event_key=f"{run_id}:{event_id}:decision",
                event_type="decision_recorded",
                collection="agent_decisions",
                payload={
                    **base,
                    "decision": dec.get("decision"),
                    "reason": dec.get("reason"),
                    "previous_slot": dec.get("previous_slot"),
                    "new_slot": dec.get("new_slot"),
                    "technician_id": dec.get("technician_id"),
                    "human_handoff": bool(state.get("human_handoff") or dec.get("human_handoff")),
                    "handoff_priority": state.get("handoff_priority") or dec.get("handoff_priority"),
                    "handoff_reason": state.get("handoff_reason"),
                    "rag_source_ids": [d.get("source_id") for d in (state.get("retrieved_documents") or [])],
                    "do_not_call": bool(state.get("do_not_call")),
                },
            )

        # 4. execution_logs
        queue_outbox_event(
            db,
            event_key=f"{run_id}:{event_id}:exec",
            event_type="execution_logged",
            collection="execution_logs",
            payload={
                **base,
                "node": state.get("current_node"),
                "input_type": state.get("input_type"),
                "raw_input": state.get("raw_input"),
                "status": state.get("status"),
                "retry_count": state.get("retry_count", 0),
                "clarification_count": state.get("clarification_count", 0),
                "errors": state.get("errors") or [],
                "retrieved_documents": state.get("retrieved_documents") or [],
                "trace_id": state.get("trace_id"),
            },
        )

        return {"persisted": True}

    graph = StateGraph(AgentState)
    graph.add_node("calling", calling_node)
    graph.add_node("validation", validation_node)
    graph.add_node("retry", retry_node)
    graph.add_node("opt_out", opt_out_node)
    graph.add_node("detail", detail_node)
    graph.add_node("safety_check", safety_check_node)
    graph.add_node("rag", rag_node)
    graph.add_node("clarify", clarify_node)
    graph.add_node("decision_agent", decision_node)
    graph.add_node("handoff", handoff_node)
    graph.add_node("persist", persist_node)

    graph.add_conditional_edges(START, route_entry, {"calling": "calling", "validation": "validation"})
    graph.add_conditional_edges("calling", route_after_calling, {"persist": "persist"})
    graph.add_conditional_edges(
        "validation",
        route_after_validation,
        {
            "detail": "detail",
            "decision": "decision_agent",
            "retry": "retry",
            "opt_out": "opt_out",
            "handoff": "handoff",
            "persist": "persist",
        },
    )
    graph.add_conditional_edges("retry", route_after_retry, {"handoff": "handoff", "persist": "persist"})
    graph.add_edge("opt_out", "persist")
    graph.add_edge("detail", "safety_check")
    graph.add_conditional_edges(
        "safety_check",
        route_after_safety,
        {
            "handoff": "handoff",
            "opt_out": "opt_out",
            "rag": "rag",
            "decision": "decision_agent",
            "clarify": "clarify",
        },
    )
    graph.add_conditional_edges("rag", route_after_rag, {"handoff": "handoff", "persist": "persist"})
    graph.add_conditional_edges("clarify", route_after_clarify, {"handoff": "handoff", "persist": "persist"})
    graph.add_conditional_edges("decision_agent", route_after_decision, {"handoff": "handoff", "persist": "persist"})
    graph.add_edge("handoff", "persist")
    graph.add_edge("persist", END)

    return graph.compile(checkpointer=checkpointer or MemorySaver())
