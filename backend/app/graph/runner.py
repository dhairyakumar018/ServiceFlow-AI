from __future__ import annotations

import os
import uuid
from typing import Any

from langsmith import traceable
from langsmith.run_helpers import get_current_run_tree
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.config import get_settings
from backend.app.database.models import CallResponse, Customer, GraphRun, Visit
from backend.app.database.mongo import MongoStore, mongo_store as default_mongo
from backend.app.graph.workflow import build_serviceflow_graph
from backend.app.rag.knowledge_base import FAQKnowledgeBase, knowledge_base as default_kb
from backend.app.schemas.domain import RunStateResponse
from backend.app.schemas.state import AgentState
from backend.app.services.outbox import flush_outbox
from backend.app.services.scheduling import format_slot, get_active_schedule_entry


def configure_langsmith_env() -> None:
    settings = get_settings()
    if settings.langsmith_api_key.strip():
        os.environ["LANGSMITH_API_KEY"] = settings.langsmith_api_key.strip()
        os.environ["LANGSMITH_PROJECT"] = settings.langsmith_project
        os.environ["LANGSMITH_TRACING"] = "true" if settings.langsmith_tracing else "false"
        os.environ["LANGCHAIN_TRACING_V2"] = os.environ["LANGSMITH_TRACING"]
        os.environ["LANGCHAIN_PROJECT"] = settings.langsmith_project


def _to_response(run: GraphRun, state: dict[str, Any], *, duplicate: bool = False) -> RunStateResponse:
    return RunStateResponse(
        run_id=run.run_id,
        thread_id=run.thread_id,
        visit_id=run.visit_id,
        customer_id=run.customer_id,
        customer_name=state.get("customer_name", ""),
        status=state.get("status", run.status),
        current_node=state.get("current_node", run.current_node),
        ivr_state=state.get("ivr_state", "LANGUAGE_SELECTION"),
        selected_language=state.get("selected_language"),
        next_prompt=state.get("next_prompt", ""),
        retry_count=int(state.get("retry_count", 0)),
        clarification_count=int(state.get("clarification_count", 0)),
        extracted_details=state.get("extracted_details"),
        retrieved_documents=state.get("retrieved_documents") or [],
        decision=state.get("decision"),
        alternatives=state.get("alternatives") or [],
        waitlist_offer=state.get("waitlist_offer"),
        human_handoff=bool(state.get("human_handoff")),
        handoff_reason=state.get("handoff_reason"),
        do_not_call=bool(state.get("do_not_call")),
        messages=state.get("messages") or [],
        errors=state.get("errors") or [],
        duplicate_event=duplicate,
        llm_mode=state.get("llm_mode", get_settings().effective_llm_mode),
        trace_id=run.trace_id,
        trace_url=run.trace_url,
    )


def _capture_trace_info() -> tuple[str | None, str | None]:
    try:
        rt = get_current_run_tree()
        if rt is not None and rt.id is not None:
            url = None
            try:
                url = rt.get_url()
            except Exception:
                url = None
            return str(rt.id), url
    except Exception:
        pass
    return None, None


class RunService:
    def __init__(
        self,
        *,
        kb: FAQKnowledgeBase | None = None,
        mongo: MongoStore | None = None,
        llm_override: Any = None,
        force_llm_mode: str | None = None,
        sync_outbox: bool = True,
    ):
        self.kb = kb or default_kb
        self.mongo = mongo or default_mongo
        self.llm_override = llm_override
        self.force_llm_mode = force_llm_mode
        self.sync_outbox = sync_outbox
        configure_langsmith_env()

    @traceable(name="serviceflow_start_run", run_type="chain")
    def start_run(
        self,
        db: Session,
        visit_id: int,
        event_id: str | None = None,
        llm_mode_override: str | None = None,
    ) -> RunStateResponse:
        settings = get_settings()
        active_llm_mode = llm_mode_override or self.force_llm_mode or settings.effective_llm_mode
        visit = db.get(Visit, visit_id)
        if visit is None:
            raise ValueError(f"Visit {visit_id} not found")
        customer = db.get(Customer, visit.customer_id)
        if customer is None:
            raise ValueError(f"Customer {visit.customer_id} not found")
        active = get_active_schedule_entry(db, visit_id)

        run_id = f"run-{uuid.uuid4().hex[:12]}"
        thread_id = f"thr-{uuid.uuid4().hex[:12]}"
        evt = event_id or f"{run_id}:start"
        trace_id, trace_url = _capture_trace_info()

        initial_state: AgentState = {
            "run_id": run_id,
            "thread_id": thread_id,
            "event_id": evt,
            "customer_id": customer.id,
            "customer_name": customer.name,
            "customer_language": customer.language,
            "visit_id": visit.id,
            "visit_appliance": visit.appliance,
            "visit_date": visit.visit_date.isoformat(),
            "current_slot_id": active.slot_id if active else None,
            "current_slot_label": format_slot(active.slot) if active else None,
            "input_type": "start",
            "raw_input": "",
            "messages": [],
            "retry_count": visit.retry_count,
            "clarification_count": 0,
            "llm_retry_count": 0,
            "ivr_state": "LANGUAGE_SELECTION",
            "selected_language": None,
            "language_retry_count": 0,
            "retrieved_documents": [],
            "alternatives": [],
            "errors": [],
            "do_not_call": customer.do_not_call,
            "human_handoff": False,
            "safety_triggered": False,
            "contradiction_detected": False,
            "llm_mode": active_llm_mode,
            "trace_id": trace_id,
        }

        graph = build_serviceflow_graph(
            db,
            kb=self.kb,
            llm_override=self.llm_override,
            force_llm_mode=active_llm_mode,
        )
        final_state = graph.invoke(
            initial_state,
            config={
                "configurable": {"thread_id": thread_id},
                "recursion_limit": settings.graph_recursion_limit,
            },
        )

        run = GraphRun(
            run_id=run_id,
            thread_id=thread_id,
            visit_id=visit.id,
            customer_id=customer.id,
            status=final_state.get("status", "awaiting_input"),
            current_node=final_state.get("current_node", "calling"),
            trace_id=trace_id,
            trace_url=trace_url,
            state_snapshot=dict(final_state),
        )
        db.add(run)
        db.commit()

        if self.sync_outbox:
            flush_outbox(db, store=self.mongo)

        return _to_response(run, dict(final_state))

    @traceable(name="serviceflow_submit_response", run_type="chain")
    def submit_response(
        self,
        db: Session,
        *,
        run_id: str,
        event_id: str,
        input_type: str,
        value: str = "",
        slot_id: int | None = None,
        llm_mode_override: str | None = None,
    ) -> RunStateResponse:
        settings = get_settings()
        active_llm_mode = llm_mode_override or self.force_llm_mode or settings.effective_llm_mode
        run = db.get(GraphRun, run_id)
        if run is None:
            raise ValueError(f"Run {run_id} not found")

        # Strict idempotency check: replay of an already-processed event_id returns current snapshot with NO duplicate writes.
        existing = db.scalar(select(CallResponse.id).where(CallResponse.event_id == event_id))
        if existing is not None:
            return _to_response(run, dict(run.state_snapshot), duplicate=True)

        visit = db.get(Visit, run.visit_id)
        customer = db.get(Customer, run.customer_id)
        active = get_active_schedule_entry(db, run.visit_id)
        trace_id, trace_url = _capture_trace_info()

        turn_state: AgentState = {
            **dict(run.state_snapshot),
            "event_id": event_id,
            "input_type": input_type,
            "raw_input": value,
            "selected_slot_id": slot_id,
            "do_not_call": bool(customer.do_not_call) if customer else bool(run.state_snapshot.get("do_not_call")),
            "current_slot_id": active.slot_id if active else None,
            "current_slot_label": format_slot(active.slot) if active else None,
            "alternatives": [],
            "waitlist_offer": None,
            "trace_id": trace_id or run.trace_id,
        }

        graph_submit = build_serviceflow_graph(
            db,
            kb=self.kb,
            llm_override=self.llm_override,
            force_llm_mode=active_llm_mode,
        )
        final_state = graph_submit.invoke(
            turn_state,
            config={
                "configurable": {"thread_id": run.thread_id},
                "recursion_limit": settings.graph_recursion_limit,
            },
        )

        run.status = final_state.get("status", run.status)
        run.current_node = final_state.get("current_node", run.current_node)
        if trace_id:
            run.trace_id = trace_id
        if trace_url:
            run.trace_url = trace_url
        run.state_snapshot = dict(final_state)
        db.commit()

        if self.sync_outbox:
            flush_outbox(db, store=self.mongo)

        return _to_response(run, dict(final_state))

    def get_run(self, db: Session, run_id: str) -> RunStateResponse:
        run = db.get(GraphRun, run_id)
        if run is None:
            raise ValueError(f"Run {run_id} not found")
        return _to_response(run, dict(run.state_snapshot))

    def resume_run(self, db: Session, run_id: str, note: str = "") -> RunStateResponse:
        """Resume a paused run by returning its durable checkpointed state (and re-syncing outbox)."""
        run = db.get(GraphRun, run_id)
        if run is None:
            raise ValueError(f"Run {run_id} not found")
        state = dict(run.state_snapshot)
        if note.strip():
            msgs = list(state.get("messages") or [])
            msgs.append({"role": "system", "node": "resume", "content": f"Resumed: {note.strip()}"})
            state["messages"] = msgs
            run.state_snapshot = state
            db.commit()
        if self.sync_outbox:
            flush_outbox(db, store=self.mongo)
        return _to_response(run, state)


run_service = RunService()
