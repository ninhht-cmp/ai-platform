-- =============================================================================
-- AI Platform — PostgreSQL Init
-- Chạy tự động khi postgres container khởi động lần đầu
-- =============================================================================

-- Enable pgvector extension for semantic search
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─── Audit log — tất cả actions của AI ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    event_id    VARCHAR(255) NOT NULL,
    event_type  VARCHAR(100) NOT NULL,
    source      VARCHAR(100) NOT NULL,
    user_id     VARCHAR(255),
    payload     JSONB NOT NULL DEFAULT '{}',
    result      JSONB,
    error       TEXT,
    duration_ms INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_log_event_type ON audit_log(event_type);
CREATE INDEX idx_audit_log_created_at ON audit_log(created_at DESC);
CREATE INDEX idx_audit_log_user_id ON audit_log(user_id);

-- ─── Jira issue cache với vector embedding ──────────────────────────────────
CREATE TABLE IF NOT EXISTS jira_issue_embeddings (
    issue_key   VARCHAR(50) PRIMARY KEY,
    summary     TEXT NOT NULL,
    description TEXT,
    embedding   vector(1536),          -- OpenAI text-embedding-3-small dimensions
    metadata    JSONB NOT NULL DEFAULT '{}',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_jira_embeddings_vector
    ON jira_issue_embeddings USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 100);

-- ─── Notification dedup — tránh spam cùng 1 notification ───────────────────
CREATE TABLE IF NOT EXISTS notification_log (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    dedup_key       VARCHAR(512) UNIQUE NOT NULL,
    channel         VARCHAR(255) NOT NULL,
    message_ts      VARCHAR(100),
    sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_notification_dedup ON notification_log(dedup_key);
CREATE INDEX idx_notification_sent_at ON notification_log(sent_at DESC);

-- Auto cleanup notifications older than 7 days
CREATE OR REPLACE FUNCTION cleanup_old_notifications()
RETURNS void AS $$
BEGIN
    DELETE FROM notification_log WHERE sent_at < NOW() - INTERVAL '7 days';
END;
$$ LANGUAGE plpgsql;

-- ─── Slack-Jira user mapping ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_mapping (
    slack_user_id   VARCHAR(100) PRIMARY KEY,
    jira_account_id VARCHAR(100) NOT NULL,
    display_name    VARCHAR(255),
    email           VARCHAR(255),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Scheduled job tracking ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS job_runs (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_name    VARCHAR(100) NOT NULL,
    status      VARCHAR(20) NOT NULL CHECK (status IN ('running', 'success', 'failed')),
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    error       TEXT,
    metadata    JSONB DEFAULT '{}'
);

CREATE INDEX idx_job_runs_job_name ON job_runs(job_name, started_at DESC);
