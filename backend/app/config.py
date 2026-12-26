from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(ROOT_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # LLM & LangSmith
    google_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    llm_mode: str = Field(default="mock", pattern="^(mock|live)$")
    llm_timeout_seconds: float = 20.0

    langsmith_tracing: bool = False
    langsmith_api_key: str = ""
    langsmith_project: str = "serviceflow-ai"

    # Databases
    database_url: str = (
        "postgresql+psycopg://serviceflow:local_dev_password@localhost:5432/serviceflow"
    )
    test_database_url: str = (
        "postgresql+psycopg://serviceflow:local_dev_password@localhost:5432/serviceflow_test"
    )
    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_database: str = "serviceflow"
    test_mongodb_database: str = "serviceflow_test"

    # RAG / ChromaDB
    chroma_persist_dir: str = str(ROOT_DIR / "backend" / ".chroma_db")
    embedding_mode: str = Field(
        default="local-multilingual",
        pattern="^(local-multilingual|gemini|chromadb-default|sentence-transformers)$",
    )
    faq_path: str = str(ROOT_DIR / "data" / "faq.md")

    # Application rules
    app_timezone: str = "Asia/Kolkata"
    demo_date: str = ""
    max_call_retries: int = 2
    max_clarifications: int = 2
    max_llm_retries: int = 2
    graph_recursion_limit: int = 20
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    # Public deployment / demo hardening
    public_demo_mode: bool = False
    admin_api_key: str = ""
    demo_live_access_key: str = ""
    rate_limit_per_minute: int = 30
    daily_live_llm_cap: int = 50
    enable_api_docs: bool = True

    # Voice AI (TTS / STT) — all keys stay strictly server-side
    tts_provider: str = Field(
        default="auto",
        pattern="^(auto|elevenlabs|sarvam|azure|browser)$",
    )
    stt_provider: str = Field(
        default="auto",
        pattern="^(auto|sarvam|deepgram|browser)$",
    )
    elevenlabs_api_key: str = ""
    elevenlabs_model_id: str = "eleven_flash_v2_5"
    elevenlabs_voice_id: str = "EXAVITQu4vr4xnSDxMaL"  # Warm neutral default; override in .env
    sarvam_api_key: str = ""
    sarvam_tts_model: str = "bulbul:v3"
    sarvam_tts_speaker: str = "anushka"
    sarvam_stt_model: str = "saaras:v4"
    azure_speech_key: str = ""
    azure_speech_region: str = "centralindia"
    azure_voice_en: str = "en-IN-PrabhatNeural"
    azure_voice_hi: str = "hi-IN-SwaraNeural"
    deepgram_api_key: str = ""
    voice_timeout_seconds: float = 15.0
    max_concurrent_voice_calls: int = 10
    max_call_duration_seconds: int = 600
    max_audio_bytes: int = 2_000_000

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    def get_visit_date(self) -> date:
        """Return explicit demo visit date if set, else tomorrow in APP_TIMEZONE."""
        if self.demo_date.strip():
            return date.fromisoformat(self.demo_date.strip())
        tz = ZoneInfo(self.app_timezone)
        return datetime.now(tz).date() + timedelta(days=1)

    def resolve_faq_path(self) -> Path:
        p = Path(self.faq_path)
        return p if p.is_absolute() else ROOT_DIR / p

    def resolve_chroma_dir(self) -> Path:
        p = Path(self.chroma_persist_dir)
        return p if p.is_absolute() else ROOT_DIR / p

    @property
    def effective_llm_mode(self) -> str:
        """Never silently claim live mode if GOOGLE_API_KEY is missing."""
        if self.llm_mode == "live" and self.google_api_key.strip():
            return "live"
        return "mock"


@lru_cache
def get_settings() -> Settings:
    return Settings()
