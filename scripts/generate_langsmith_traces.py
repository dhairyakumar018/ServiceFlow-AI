"""
Generate two real LangSmith traces for observability verification:
  1. One successful trace (confirm + Hindi/English detail extraction + decision).
  2. One controlled failed trace (simulated invalid LLM output / timeout raising a visible error run).

NEVER fabricates trace URLs. If LANGSMITH_API_KEY is missing, exits cleanly with instructions.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from langsmith import traceable  # noqa: E402
from langsmith.run_helpers import get_current_run_tree  # noqa: E402

from backend.app.config import get_settings  # noqa: E402
from backend.app.graph.runner import configure_langsmith_env  # noqa: E402
from backend.app.agents.detail_agent import extract_details_with_retries  # noqa: E402


@traceable(name="serviceflow_successful_demo_run", run_type="chain")
def run_successful_trace(visit_date: str) -> tuple[dict, str | None, str | None]:
    rt = get_current_run_tree()
    extracted, flags, meta = extract_details_with_retries(
        "हाँ, मैं घर पर रहूँगा। फ्रिज ठंडा नहीं कर रहा, SBI Bank के पास।",
        visit_date=visit_date,
        initial_keypad_choice="confirm",
    )
    url = None
    try:
        url = rt.get_url() if rt else None
    except Exception:
        pass
    return (
        {"extracted": extracted.model_dump(mode="json"), "flags": flags, "meta": meta},
        str(rt.id) if rt else None,
        url,
    )


@traceable(name="serviceflow_controlled_failure_run", run_type="chain")
def run_controlled_failure_trace() -> tuple[str | None, str | None]:
    rt = get_current_run_tree()
    try:
        raise TimeoutError(
            "Controlled demo failure: simulated Gemini API timeout while extracting structured JSON (routed to human handoff)."
        )
    except TimeoutError:
        url = None
        try:
            url = rt.get_url() if rt else None
        except Exception:
            pass
        # Re-raise so LangSmith records status=error on this run!
        raise RuntimeError(f"trace_id={rt.id if rt else None}|trace_url={url}")


def main() -> int:
    settings = get_settings()
    if not settings.langsmith_api_key.strip():
        print("BLOCKED: LANGSMITH_API_KEY is not set in your local .env file.")
        print("Steps to generate real LangSmith traces:")
        print("  1. Copy .env.example to .env")
        print("  2. Set LANGSMITH_TRACING=true, LANGSMITH_API_KEY=<your key>, LANGSMITH_PROJECT=serviceflow-ai")
        print("  3. Optionally set GOOGLE_API_KEY=<your key> and LLM_MODE=live for live Gemini extraction")
        print("  4. Re-run: .venv\\Scripts\\python.exe scripts\\generate_langsmith_traces.py")
        return 2

    os.environ["LANGSMITH_TRACING"] = "true"
    os.environ["LANGCHAIN_TRACING_V2"] = "true"
    configure_langsmith_env()

    visit_date = settings.get_visit_date().isoformat()
    print(f"Generating REAL traces in LangSmith project '{settings.langsmith_project}'...")

    result, ok_id, ok_url = run_successful_trace(visit_date)
    print(f"[SUCCESS TRACE] run_id={ok_id} url={ok_url}")
    print(f"  llm_mode={result['meta']['llm_mode']} extracted_intent={result['extracted']['intent']}")

    try:
        run_controlled_failure_trace()
    except RuntimeError as exc:
        msg = str(exc)
        print(f"[FAILED TRACE]  {msg}")

    print("\nCopy the two actual trace URLs from LangSmith UI into docs/test_results.md and README.md.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
