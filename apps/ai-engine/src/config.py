"""
AI Engine Config — Pydantic Settings
Validates env vars at startup, crashes fast with clear message if anything missing.
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # ─── App ──────────────────────────────────────────────────────────────────
    NODE_ENV: str = "development"
    LOG_LEVEL: str = "info"
    SERVICE_NAME: str = "ai-engine"
    PORT: int = 3001

    # ─── Jira ─────────────────────────────────────────────────────────────────
    JIRA_BASE_URL: str
    JIRA_API_TOKEN: str
    JIRA_USER_EMAIL: str
    JIRA_DEFAULT_PROJECT: str = "ENG"

    # ─── Slack ────────────────────────────────────────────────────────────────
    SLACK_BOT_TOKEN: str

    # ─── AI ───────────────────────────────────────────────────────────────────
    ANTHROPIC_API_KEY: str

    # ─── Infrastructure ───────────────────────────────────────────────────────
    REDIS_URL: str
    KAFKA_BROKERS: str
    DATABASE_URL: str

    @property
    def kafka_brokers_list(self) -> list[str]:
        return [b.strip() for b in self.KAFKA_BROKERS.split(",")]


settings = Settings()
