"""Settings from the environment (or a .env file next to the service). Secrets never have defaults."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    port: int = 8000
    log_level: Literal["debug", "info", "warning", "error"] = "info"
    database_url: str = Field(min_length=1)
    db_pool_max: int = Field(default=5, ge=1, le=50)
    db_statement_timeout_ms: int = Field(default=5000, ge=100)

    # Shared with the Express API only. Separate from the user-token secret on purpose.
    analytics_service_secret: SecretStr = Field(min_length=32)
    service_token_max_age_seconds: int = Field(default=120, ge=10, le=900)

    # AI briefing. "off" keeps every analytics endpoint working and answers briefings from rules.
    ai_provider: Literal["off", "fake", "openai-compatible"] = "off"
    ai_base_url: str = "https://api.groq.com/openai/v1"
    ai_model: str = ""
    ai_fallback_model: str = ""
    ai_api_key: SecretStr = SecretStr("")
    ai_timeout_seconds: float = Field(default=20.0, gt=0, le=120)
    ai_max_retries: int = Field(default=2, ge=0, le=5)
    ai_max_concurrency: int = Field(default=4, ge=1, le=64)
    ai_queue_wait_seconds: float = Field(default=2.0, ge=0, le=30)
    ai_rate_limit_per_minute: int = Field(default=6, ge=1)
    ai_max_output_tokens: int = Field(default=900, ge=100, le=4000)

    # Retrieval over the assistant's chunks; must match how the API indexed them.
    embedding_model: str = "local-hash"
    embedding_version: int = 1
    retrieval_k: int = Field(default=8, ge=1, le=20)
