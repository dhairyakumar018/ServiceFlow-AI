from __future__ import annotations

import asyncio
import base64
import hmac
import time
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Header, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from backend.app.api.security import check_rate_limit, resolve_request_llm_mode
from backend.app.config import get_settings
from backend.app.database.postgres import SessionLocal
from backend.app.graph.runner import run_service
from backend.app.voice.providers import (
    list_voice_providers,
    resolve_stt_provider,
    synthesize_speech_safe,
)
from backend.app.voice.text_normalizer import clean_spoken_text
from backend.app.voice.transport import BrowserWebSocketTransport

router = APIRouter(tags=["voice"])

_active_ws_sessions: dict[str, float] = {}
_ws_lock = asyncio.Lock()


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1500)
    provider: str = Field(default="auto", pattern="^(auto|elevenlabs|sarvam|azure|browser)$")
    language: str = Field(default="auto", max_length=16)
    voice_id: str | None = Field(default=None, max_length=128)
    speed: float = Field(default=1.0, ge=0.7, le=1.3)
    stability: float = Field(default=0.55, ge=0.0, le=1.0)


class STTRequest(BaseModel):
    audio_base64: str = Field(..., min_length=4)
    mime_type: str = Field(default="audio/webm", max_length=64)
    provider: str = Field(default="auto", pattern="^(auto|sarvam|deepgram|browser)$")
    language: str = Field(default="auto", max_length=16)


def _allow_live_voice(demo_live_key: str | None) -> bool:
    s = get_settings()
    if not s.public_demo_mode:
        return True
    expected = s.demo_live_access_key.strip()
    if not expected or not demo_live_key:
        return False
    return hmac.compare_digest(demo_live_key.strip(), expected)


@router.get("/voice/providers")
def get_voice_providers():
    return list_voice_providers()


@router.post("/voice/tts", dependencies=[Depends(check_rate_limit)])
async def voice_tts(
    body: TTSRequest,
    x_demo_live_key: str | None = Header(default=None, alias="X-Demo-Live-Key"),
):
    allow_live = _allow_live_voice(x_demo_live_key)
    res = await synthesize_speech_safe(
        body.text,
        provider_name=body.provider,
        language=body.language,
        voice_id=body.voice_id,
        speed=body.speed,
        stability=body.stability,
        allow_live=allow_live,
    )
    return {
        "provider": res.provider,
        "model": res.model,
        "voice": res.voice,
        "mime_type": res.mime_type,
        "audio_base64": base64.b64encode(res.audio_bytes).decode("ascii") if res.audio_bytes else None,
        "spoken_text": clean_spoken_text(body.text),
        "latency_ms": res.latency_ms,
        "cached": res.cached,
        "fallback_to_browser": res.fallback_to_browser,
        "error": res.error,
    }


@router.post("/voice/stt", dependencies=[Depends(check_rate_limit)])
async def voice_stt(
    body: STTRequest,
    x_demo_live_key: str | None = Header(default=None, alias="X-Demo-Live-Key"),
):
    s = get_settings()
    if not _allow_live_voice(x_demo_live_key):
        return {
            "provider": "browser",
            "model": "web-speech-recognition",
            "text": "",
            "language": body.language,
            "latency_ms": 0,
            "fallback_to_browser": True,
            "error": None,
        }
    try:
        audio_bytes = base64.b64decode(body.audio_base64, validate=True)
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid base64 audio payload.")

    if len(audio_bytes) > s.max_audio_bytes:
        raise HTTPException(status_code=413, detail=f"Audio exceeds {s.max_audio_bytes} byte limit.")

    provider = resolve_stt_provider(body.provider)
    if provider is None:
        return {
            "provider": "browser",
            "model": "web-speech-recognition",
            "text": "",
            "language": body.language,
            "latency_ms": 0,
            "fallback_to_browser": True,
            "error": None,
        }
    try:
        res = await provider.transcribe(audio_bytes, mime_type=body.mime_type, language=body.language)
        return {
            "provider": res.provider,
            "model": res.model,
            "text": res.text,
            "language": res.language,
            "latency_ms": res.latency_ms,
            "fallback_to_browser": False,
            "error": None,
        }
    except Exception as exc:
        return {
            "provider": "browser",
            "model": "web-speech-recognition",
            "text": "",
            "language": body.language,
            "latency_ms": 0,
            "fallback_to_browser": True,
            "error": f"{provider.name} STT unavailable: {type(exc).__name__}",
        }


async def _emit_tts_stream(
    transport: BrowserWebSocketTransport,
    *,
    message_id: str,
    text: str,
    voice_cfg: dict[str, Any],
    allow_live: bool,
) -> int:
    """Synthesize and stream audio chunks over the call WebSocket, returning actual TTS latency in ms."""
    spoken = clean_spoken_text(text)
    if not spoken:
        return 0
    tts_res = await synthesize_speech_safe(
        spoken,
        provider_name=str(voice_cfg.get("tts_provider", "auto")),
        language=str(voice_cfg.get("language", "auto")),
        voice_id=voice_cfg.get("voice_id") or None,
        speed=float(voice_cfg.get("speed", 1.0)),
        stability=float(voice_cfg.get("stability", 0.55)),
        allow_live=allow_live,
    )
    await transport.send_event(
        "audio.started",
        {
            "message_id": message_id,
            "provider": tts_res.provider,
            "model": tts_res.model,
            "voice": tts_res.voice,
            "mime_type": tts_res.mime_type,
            "spoken_text": spoken,
            "cached": tts_res.cached,
            "latency_ms": tts_res.latency_ms,
            "fallback_to_browser": tts_res.fallback_to_browser,
            "error": tts_res.error,
        },
    )
    if tts_res.audio_bytes and not tts_res.fallback_to_browser:
        # Chunk at 24 KB base64-friendly slices for progressive buffering on the client
        chunk_size = 24 * 1024
        seq = 0
        for offset in range(0, len(tts_res.audio_bytes), chunk_size):
            chunk = tts_res.audio_bytes[offset : offset + chunk_size]
            await transport.send_event(
                "audio.chunk",
                {
                    "message_id": message_id,
                    "seq": seq,
                    "data": base64.b64encode(chunk).decode("ascii"),
                },
            )
            seq += 1
    await transport.send_event("audio.completed", {"message_id": message_id})
    return tts_res.latency_ms


@router.websocket("/ws/calls/{session_id}")
async def voice_call_ws(websocket: WebSocket, session_id: str):
    """
    Real-time browser-based simulated voice call WebSocket.
    Delegates every DTMF and speech turn to the existing LangGraph RunService.
    """
    s = get_settings()

    # Validate Origin in public deployment mode
    origin = websocket.headers.get("origin")
    if s.public_demo_mode and origin and origin not in s.cors_origin_list:
        await websocket.close(code=4403)
        return

    async with _ws_lock:
        if len(_active_ws_sessions) >= s.max_concurrent_voice_calls:
            await websocket.close(code=4429)
            return
        _active_ws_sessions[session_id] = time.monotonic()

    await websocket.accept()
    transport = BrowserWebSocketTransport(websocket)
    current_run_id: str | None = None
    call_started_at = time.monotonic()

    try:
        while True:
            elapsed = time.monotonic() - call_started_at
            if elapsed > s.max_call_duration_seconds:
                await transport.send_event("call.ended", {"reason": "max_duration_reached"})
                break

            try:
                msg = await asyncio.wait_for(websocket.receive_json(), timeout=45.0)
            except asyncio.TimeoutError:
                await transport.send_event("heartbeat", {"ts": time.time()})
                continue

            action = str(msg.get("action", "")).strip()
            voice_cfg = msg.get("voice") or {}
            demo_live_key = msg.get("demo_live_key") or websocket.headers.get("x-demo-live-key")
            allow_live = _allow_live_voice(demo_live_key)
            llm_mode = resolve_request_llm_mode(x_demo_live_key=demo_live_key)

            if action == "ping":
                await transport.send_event("heartbeat", {"ts": time.time()})
                continue

            if action == "start_call":
                visit_id = int(msg["visit_id"])
                await transport.send_event("call.started", {"session_id": session_id, "visit_id": visit_id})
                await transport.send_event("call.ringing", {"session_id": session_id})
                t0 = time.perf_counter()
                with SessionLocal() as db:
                    state = run_service.start_run(
                        db,
                        visit_id=visit_id,
                        event_id=f"ws-{session_id}-start-{uuid.uuid4().hex[:6]}",
                        llm_mode_override=llm_mode,
                    )
                agent_ms = int((time.perf_counter() - t0) * 1000)
                current_run_id = state.run_id
                await transport.send_event("call.connected", {"run_id": state.run_id, "visit_id": visit_id})
                msg_id = f"{state.run_id}:m{len(state.messages)}"
                await transport.send_event(
                    "agent.response",
                    {
                        "message_id": msg_id,
                        "state": state.model_dump(mode="json"),
                        "metrics": {"stt_ms": 0, "agent_ms": agent_ms, "tts_ms": 0, "total_ms": agent_ms},
                    },
                )
                tts_ms = await _emit_tts_stream(
                    transport,
                    message_id=msg_id,
                    text=state.next_prompt,
                    voice_cfg=voice_cfg,
                    allow_live=allow_live,
                )
                if state.status == "opted_out":
                    await transport.send_event("call.ended", {"reason": "opted_out", "tts_ms": tts_ms})
                continue

            if action == "dtmf":
                if not current_run_id:
                    current_run_id = msg.get("run_id")
                if not current_run_id:
                    await transport.send_event("call.error", {"detail": "No active call run."})
                    continue
                digit = str(msg.get("digit", "")).strip()
                await transport.send_event("dtmf.received", {"digit": digit})
                await transport.send_event("agent.processing", {"run_id": current_run_id})
                t0 = time.perf_counter()
                with SessionLocal() as db:
                    state = run_service.submit_response(
                        db,
                        run_id=current_run_id,
                        event_id=f"ws-{session_id}-dtmf-{uuid.uuid4().hex[:8]}",
                        input_type="keypad",
                        value=digit,
                        llm_mode_override=llm_mode,
                    )
                agent_ms = int((time.perf_counter() - t0) * 1000)
                msg_id = f"{state.run_id}:m{len(state.messages)}"
                tts_ms = await _emit_tts_stream(
                    transport,
                    message_id=msg_id,
                    text=state.next_prompt,
                    voice_cfg=voice_cfg,
                    allow_live=allow_live,
                )
                await transport.send_event(
                    "agent.response",
                    {
                        "message_id": msg_id,
                        "state": state.model_dump(mode="json"),
                        "metrics": {
                            "stt_ms": 0,
                            "agent_ms": agent_ms,
                            "tts_ms": tts_ms,
                            "total_ms": agent_ms + tts_ms,
                        },
                    },
                )
                if state.status in ("completed", "handoff_pending", "opted_out"):
                    await transport.send_event("call.ended", {"reason": state.status})
                continue

            if action in ("transcript", "audio_utterance", "no_answer", "accept_slot"):
                if not current_run_id:
                    current_run_id = msg.get("run_id")
                if not current_run_id:
                    await transport.send_event("call.error", {"detail": "No active call run."})
                    continue

                t_total = time.perf_counter()
                stt_ms = 0
                text_val = str(msg.get("text", "")).strip()

                if action == "audio_utterance":
                    await transport.send_event("speech.ended", {"session_id": session_id})
                    if not allow_live:
                        await transport.send_event("call.error", {"detail": "Server STT disabled for anonymous demo sessions; use browser speech recognition."})
                        continue
                    try:
                        audio_bytes = base64.b64decode(str(msg.get("audio_base64", "")), validate=True)
                    except Exception:
                        await transport.send_event("call.error", {"detail": "Invalid audio data."})
                        continue
                    if len(audio_bytes) > s.max_audio_bytes:
                        await transport.send_event("call.error", {"detail": "Audio utterance too large."})
                        continue
                    stt_prov = resolve_stt_provider(str(voice_cfg.get("stt_provider", "auto")))
                    if stt_prov is None:
                        await transport.send_event("call.error", {"detail": "No server STT provider configured."})
                        continue
                    stt_res = await stt_prov.transcribe(
                        audio_bytes,
                        mime_type=str(msg.get("mime_type", "audio/webm")),
                        language=str(voice_cfg.get("language", "auto")),
                    )
                    stt_ms = stt_res.latency_ms
                    text_val = stt_res.text
                    await transport.send_event(
                        "transcript.final",
                        {"text": text_val, "provider": stt_res.provider, "latency_ms": stt_ms},
                    )
                    if not text_val:
                        continue
                elif action == "transcript":
                    await transport.send_event("transcript.final", {"text": text_val, "provider": "client"})

                await transport.send_event("agent.processing", {"run_id": current_run_id})
                t_agent = time.perf_counter()
                input_type = "no_answer" if action == "no_answer" else "accept_slot" if action == "accept_slot" else "text"
                slot_id = int(msg["slot_id"]) if action == "accept_slot" and msg.get("slot_id") else None
                with SessionLocal() as db:
                    state = run_service.submit_response(
                        db,
                        run_id=current_run_id,
                        event_id=f"ws-{session_id}-{input_type}-{uuid.uuid4().hex[:8]}",
                        input_type=input_type,
                        value=text_val,
                        slot_id=slot_id,
                        llm_mode_override=llm_mode,
                    )
                agent_ms = int((time.perf_counter() - t_agent) * 1000)
                msg_id = f"{state.run_id}:m{len(state.messages)}"
                tts_ms = 0
                if action != "no_answer":
                    tts_ms = await _emit_tts_stream(
                        transport,
                        message_id=msg_id,
                        text=state.next_prompt,
                        voice_cfg=voice_cfg,
                        allow_live=allow_live,
                    )
                total_ms = int((time.perf_counter() - t_total) * 1000)
                await transport.send_event(
                    "agent.response",
                    {
                        "message_id": msg_id,
                        "state": state.model_dump(mode="json"),
                        "metrics": {
                            "stt_ms": stt_ms,
                            "agent_ms": agent_ms,
                            "tts_ms": tts_ms,
                            "total_ms": total_ms,
                        },
                    },
                )
                if state.status in ("completed", "handoff_pending", "opted_out", "retry_pending"):
                    await transport.send_event("call.ended", {"reason": state.status})
                continue

            if action == "end_call":
                await transport.send_event("call.ended", {"reason": "user_ended"})
                break
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await transport.send_event("call.error", {"detail": type(exc).__name__})
        except Exception:
            pass
    finally:
        async with _ws_lock:
            _active_ws_sessions.pop(session_id, None)
        await transport.close()
