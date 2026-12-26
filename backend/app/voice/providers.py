from __future__ import annotations

import base64
import hashlib
import time
from abc import ABC, abstractmethod
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any
from xml.sax.saxutils import escape as xml_escape

import httpx

from backend.app.config import get_settings
from backend.app.voice.text_normalizer import clean_spoken_text, detect_speech_language


@dataclass
class TTSResult:
    provider: str
    model: str
    voice: str
    mime_type: str
    audio_bytes: bytes
    latency_ms: int
    cached: bool = False
    fallback_to_browser: bool = False
    error: str | None = None


@dataclass
class STTResult:
    provider: str
    model: str
    text: str
    language: str
    latency_ms: int
    fallback_to_browser: bool = False
    error: str | None = None


class AudioCache:
    """Small bounded LRU cache for repeated static IVR greetings and prompts."""

    def __init__(self, max_items: int = 64):
        self.max_items = max_items
        self._store: OrderedDict[str, tuple[bytes, str, str, str]] = OrderedDict()

    def make_key(self, provider: str, voice: str, lang: str, text: str, speed: float) -> str:
        digest = hashlib.sha256(f"{provider}|{voice}|{lang}|{speed:.2f}|{text}".encode("utf-8")).hexdigest()
        return digest[:32]

    def get(self, key: str) -> tuple[bytes, str, str, str] | None:
        item = self._store.get(key)
        if item is not None:
            self._store.move_to_end(key)
        return item

    def set(self, key: str, value: tuple[bytes, str, str, str]) -> None:
        self._store[key] = value
        self._store.move_to_end(key)
        while len(self._store) > self.max_items:
            self._store.popitem(last=False)


audio_cache = AudioCache(max_items=64)


class TTSProvider(ABC):
    name: str

    @abstractmethod
    async def synthesize(
        self,
        text: str,
        *,
        language: str = "auto",
        voice_id: str | None = None,
        speed: float = 1.0,
        stability: float = 0.55,
    ) -> TTSResult:
        raise NotImplementedError


class STTProvider(ABC):
    name: str

    @abstractmethod
    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "auto",
    ) -> STTResult:
        raise NotImplementedError


class ElevenLabsTTSProvider(TTSProvider):
    """Official ElevenLabs REST streaming endpoint using eleven_flash_v2_5 (low latency, multilingual)."""

    name = "elevenlabs"

    async def synthesize(
        self,
        text: str,
        *,
        language: str = "auto",
        voice_id: str | None = None,
        speed: float = 1.0,
        stability: float = 0.55,
    ) -> TTSResult:
        s = get_settings()
        vid = voice_id or s.elevenlabs_voice_id
        model = s.elevenlabs_model_id
        t0 = time.perf_counter()
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{vid}/stream"
        payload: dict[str, Any] = {
            "text": text,
            "model_id": model,
            "voice_settings": {
                "stability": max(0.0, min(1.0, stability)),
                "similarity_boost": 0.78,
                "speed": max(0.7, min(1.2, speed)),
            },
        }
        headers = {
            "xi-api-key": s.elevenlabs_api_key.strip(),
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        }
        async with httpx.AsyncClient(timeout=s.voice_timeout_seconds) as client:
            resp = await client.post(url, json=payload, headers=headers, params={"output_format": "mp3_44100_128"})
            resp.raise_for_status()
            audio = resp.content
        return TTSResult(
            provider=self.name,
            model=model,
            voice=vid,
            mime_type="audio/mpeg",
            audio_bytes=audio,
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class SarvamTTSProvider(TTSProvider):
    """Official Sarvam AI Bulbul TTS endpoint (strong Indian-language HI/EN/Hinglish quality)."""

    name = "sarvam"

    async def synthesize(
        self,
        text: str,
        *,
        language: str = "auto",
        voice_id: str | None = None,
        speed: float = 1.0,
        stability: float = 0.55,
    ) -> TTSResult:
        s = get_settings()
        lang_code = detect_speech_language(text, language)
        speaker = voice_id or ("abhilash" if lang_code == "en-IN" else s.sarvam_tts_speaker)
        model = s.sarvam_tts_model
        t0 = time.perf_counter()
        payload = {
            "text": text[:2400],
            "target_language_code": lang_code,
            "model": model,
            "speaker": speaker,
            "pace": max(0.5, min(2.0, speed)),
        }
        headers = {
            "api-subscription-key": s.sarvam_api_key.strip(),
            "Content-Type": "application/json",
        }
        async with httpx.AsyncClient(timeout=s.voice_timeout_seconds) as client:
            resp = await client.post("https://api.sarvam.ai/text-to-speech", json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        audios = data.get("audios") or []
        if not audios:
            raise ValueError("Sarvam TTS returned no audio payload")
        audio = base64.b64decode(audios[0])
        return TTSResult(
            provider=self.name,
            model=model,
            voice=speaker,
            mime_type="audio/wav",
            audio_bytes=audio,
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class AzureNeuralTTSProvider(TTSProvider):
    """Official Azure AI Speech REST SSML endpoint for en-IN / hi-IN neural voices."""

    name = "azure"

    async def synthesize(
        self,
        text: str,
        *,
        language: str = "auto",
        voice_id: str | None = None,
        speed: float = 1.0,
        stability: float = 0.55,
    ) -> TTSResult:
        s = get_settings()
        lang_code = detect_speech_language(text, language)
        voice = voice_id or (s.azure_voice_hi if lang_code == "hi-IN" else s.azure_voice_en)
        rate_pct = int((max(0.7, min(1.3, speed)) - 1.0) * 100)
        ssml = (
            f'<speak version="1.0" xml:lang="{lang_code}">'
            f'<voice name="{xml_escape(voice)}">'
            f'<prosody rate="{rate_pct:+d}%">{xml_escape(text)}</prosody>'
            f"</voice></speak>"
        )
        endpoint = f"https://{s.azure_speech_region}.tts.speech.microsoft.com/cognitiveservices/v1"
        headers = {
            "Ocp-Apim-Subscription-Key": s.azure_speech_key.strip(),
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
            "User-Agent": "ServiceFlowAI",
        }
        t0 = time.perf_counter()
        async with httpx.AsyncClient(timeout=s.voice_timeout_seconds) as client:
            resp = await client.post(endpoint, content=ssml.encode("utf-8"), headers=headers)
            resp.raise_for_status()
            audio = resp.content
        return TTSResult(
            provider=self.name,
            model="azure-neural",
            voice=voice,
            mime_type="audio/mpeg",
            audio_bytes=audio,
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class SarvamSTTProvider(STTProvider):
    """Official Sarvam AI Saaras v4 STT endpoint (codemix mode handles HI/EN/Hinglish seamlessly)."""

    name = "sarvam"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "auto",
    ) -> STTResult:
        s = get_settings()
        t0 = time.perf_counter()
        ext = "wav" if "wav" in mime_type else "mp3" if "mpeg" in mime_type else "webm"
        files = {"file": (f"utterance.{ext}", audio_bytes, mime_type)}
        data = {
            "model": s.sarvam_stt_model,
            "mode": "codemix",
            "language_code": "unknown" if language == "auto" else language,
        }
        headers = {"api-subscription-key": s.sarvam_api_key.strip()}
        async with httpx.AsyncClient(timeout=s.voice_timeout_seconds) as client:
            resp = await client.post(
                "https://api.sarvam.ai/speech-to-text",
                files=files,
                data=data,
                headers=headers,
            )
            resp.raise_for_status()
            body = resp.json()
        return STTResult(
            provider=self.name,
            model=s.sarvam_stt_model,
            text=str(body.get("transcript", "")).strip(),
            language=str(body.get("language_code", language)),
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


class DeepgramSTTProvider(STTProvider):
    """Official Deepgram REST listen endpoint (nova-2)."""

    name = "deepgram"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        mime_type: str = "audio/webm",
        language: str = "auto",
    ) -> STTResult:
        s = get_settings()
        t0 = time.perf_counter()
        params = {"model": "nova-2", "smart_format": "true"}
        if language == "hi-IN":
            params["language"] = "hi"
        elif language == "en-IN":
            params["language"] = "en-IN"
        else:
            params["detect_language"] = "true"
        headers = {
            "Authorization": f"Token {s.deepgram_api_key.strip()}",
            "Content-Type": mime_type,
        }
        async with httpx.AsyncClient(timeout=s.voice_timeout_seconds) as client:
            resp = await client.post(
                "https://api.deepgram.com/v1/listen",
                params=params,
                content=audio_bytes,
                headers=headers,
            )
            resp.raise_for_status()
            body = resp.json()
        alt = (
            (((body.get("results") or {}).get("channels") or [{}])[0].get("alternatives") or [{}])[0]
        )
        return STTResult(
            provider=self.name,
            model="nova-2",
            text=str(alt.get("transcript", "")).strip(),
            language=language,
            latency_ms=int((time.perf_counter() - t0) * 1000),
        )


def resolve_tts_provider(requested: str = "auto") -> TTSProvider | None:
    s = get_settings()
    choice = requested if requested != "auto" else s.tts_provider
    if choice == "browser":
        return None
    if choice == "elevenlabs" and s.elevenlabs_api_key.strip():
        return ElevenLabsTTSProvider()
    if choice == "sarvam" and s.sarvam_api_key.strip():
        return SarvamTTSProvider()
    if choice == "azure" and s.azure_speech_key.strip():
        return AzureNeuralTTSProvider()
    if choice == "auto":
        # Preference order: ElevenLabs -> Sarvam -> Azure -> browser fallback
        if s.elevenlabs_api_key.strip():
            return ElevenLabsTTSProvider()
        if s.sarvam_api_key.strip():
            return SarvamTTSProvider()
        if s.azure_speech_key.strip():
            return AzureNeuralTTSProvider()
    return None


def resolve_stt_provider(requested: str = "auto") -> STTProvider | None:
    s = get_settings()
    choice = requested if requested != "auto" else s.stt_provider
    if choice == "browser":
        return None
    if choice == "sarvam" and s.sarvam_api_key.strip():
        return SarvamSTTProvider()
    if choice == "deepgram" and s.deepgram_api_key.strip():
        return DeepgramSTTProvider()
    if choice == "auto":
        if s.sarvam_api_key.strip():
            return SarvamSTTProvider()
        if s.deepgram_api_key.strip():
            return DeepgramSTTProvider()
    return None


async def synthesize_speech_safe(
    raw_text: str,
    *,
    provider_name: str = "auto",
    language: str = "auto",
    voice_id: str | None = None,
    speed: float = 1.0,
    stability: float = 0.55,
    allow_live: bool = True,
) -> TTSResult:
    """Normalize text, check LRU cache, invoke configured neural TTS, or gracefully fall back to browser TTS."""
    spoken = clean_spoken_text(raw_text)
    if not spoken:
        return TTSResult(
            provider="browser",
            model="none",
            voice="default",
            mime_type="",
            audio_bytes=b"",
            latency_ms=0,
            fallback_to_browser=True,
        )

    provider = resolve_tts_provider(provider_name) if allow_live else None
    if provider is None:
        return TTSResult(
            provider="browser",
            model="web-speech-synthesis",
            voice=detect_speech_language(spoken, language),
            mime_type="",
            audio_bytes=b"",
            latency_ms=0,
            fallback_to_browser=True,
        )

    lang_code = detect_speech_language(spoken, language)
    cache_voice = voice_id or "default"
    key = audio_cache.make_key(provider.name, cache_voice, lang_code, spoken, speed)
    hit = audio_cache.get(key)
    if hit is not None:
        audio_bytes, mime_type, model, voice = hit
        return TTSResult(
            provider=provider.name,
            model=model,
            voice=voice,
            mime_type=mime_type,
            audio_bytes=audio_bytes,
            latency_ms=0,
            cached=True,
        )

    try:
        res = await provider.synthesize(
            spoken,
            language=lang_code,
            voice_id=voice_id,
            speed=speed,
            stability=stability,
        )
        audio_cache.set(key, (res.audio_bytes, res.mime_type, res.model, res.voice))
        return res
    except Exception as exc:
        return TTSResult(
            provider="browser",
            model="web-speech-synthesis",
            voice=lang_code,
            mime_type="",
            audio_bytes=b"",
            latency_ms=0,
            fallback_to_browser=True,
            error=f"{provider.name} TTS unavailable: {type(exc).__name__}",
        )


def list_voice_providers() -> dict[str, Any]:
    """Return provider availability & voice catalog with ZERO secrets exposed."""
    s = get_settings()
    return {
        "tts": {
            "active_default": (resolve_tts_provider("auto").name if resolve_tts_provider("auto") else "browser"),
            "providers": [
                {
                    "id": "elevenlabs",
                    "label": "ElevenLabs (Flash v2.5 Multilingual)",
                    "configured": bool(s.elevenlabs_api_key.strip()),
                    "model": s.elevenlabs_model_id,
                    "voices": [
                        {"id": s.elevenlabs_voice_id, "label": "Default Warm Multilingual", "gender": "female", "lang": "multilingual"},
                    ],
                },
                {
                    "id": "sarvam",
                    "label": "Sarvam AI (Bulbul Indian Voices)",
                    "configured": bool(s.sarvam_api_key.strip()),
                    "model": s.sarvam_tts_model,
                    "voices": [
                        {"id": "anushka", "label": "Anushka (Female · EN/HI)", "gender": "female", "lang": "hi-IN"},
                        {"id": "abhilash", "label": "Abhilash (Male · EN/HI)", "gender": "male", "lang": "hi-IN"},
                    ],
                },
                {
                    "id": "azure",
                    "label": "Azure Neural Speech (en-IN / hi-IN)",
                    "configured": bool(s.azure_speech_key.strip()),
                    "model": "azure-neural",
                    "voices": [
                        {"id": "en-IN-NeerjaNeural", "label": "Neerja (Female · en-IN)", "gender": "female", "lang": "en-IN"},
                        {"id": "en-IN-PrabhatNeural", "label": "Prabhat (Male · en-IN)", "gender": "male", "lang": "en-IN"},
                        {"id": "hi-IN-SwaraNeural", "label": "Swara (Female · hi-IN)", "gender": "female", "lang": "hi-IN"},
                        {"id": "hi-IN-MadhurNeural", "label": "Madhur (Male · hi-IN)", "gender": "male", "lang": "hi-IN"},
                    ],
                },
                {
                    "id": "browser",
                    "label": "Browser SpeechSynthesis (Fallback)",
                    "configured": True,
                    "model": "web-speech-synthesis",
                    "voices": [
                        {"id": "hi-IN", "label": "Browser Hindi (hi-IN)", "gender": "neutral", "lang": "hi-IN"},
                        {"id": "en-IN", "label": "Browser Indian English (en-IN)", "gender": "neutral", "lang": "en-IN"},
                    ],
                },
            ],
        },
        "stt": {
            "active_default": (resolve_stt_provider("auto").name if resolve_stt_provider("auto") else "browser"),
            "providers": [
                {
                    "id": "sarvam",
                    "label": "Sarvam AI (Saaras v4 Codemix)",
                    "configured": bool(s.sarvam_api_key.strip()),
                    "model": s.sarvam_stt_model,
                },
                {
                    "id": "deepgram",
                    "label": "Deepgram (Nova-2)",
                    "configured": bool(s.deepgram_api_key.strip()),
                    "model": "nova-2",
                },
                {
                    "id": "browser",
                    "label": "Browser SpeechRecognition (Fallback)",
                    "configured": True,
                    "model": "web-speech-recognition",
                },
            ],
        },
        "limits": {
            "max_concurrent_voice_calls": s.max_concurrent_voice_calls,
            "max_call_duration_seconds": s.max_call_duration_seconds,
            "max_audio_bytes": s.max_audio_bytes,
        },
    }
