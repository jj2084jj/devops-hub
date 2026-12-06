-- DevOps Hub: Multi-Service Analytics & CMS Schema

CREATE TABLE IF NOT EXISTS services (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    write_key VARCHAR(128) NOT NULL,
    allowed_origins JSONB NOT NULL DEFAULT '["http://localhost:3000", "http://localhost:5173"]'::jsonb,
    funnel_steps JSONB NOT NULL DEFAULT '["page_view", "signup", "core_action", "share_click"]'::jsonb,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS analytics_events (
    id BIGSERIAL PRIMARY KEY,
    service_id VARCHAR(64) NOT NULL DEFAULT 'default',
    env VARCHAR(16) NOT NULL DEFAULT 'prod',
    is_bot BOOLEAN NOT NULL DEFAULT FALSE,
    visitor_id VARCHAR(128) NOT NULL,
    session_id VARCHAR(128),
    guest_token VARCHAR(128),
    client_event_id VARCHAR(64),
    event_seq INT,
    event_name VARCHAR(64) NOT NULL,
    page_path VARCHAR(256),
    referrer VARCHAR(512),
    utm_source VARCHAR(128),
    utm_medium VARCHAR(128),
    utm_campaign VARCHAR(128),
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    user_agent VARCHAR(512),
    ip_hash VARCHAR(64),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 기존 테이블 무중단 업그레이드용 멱등 컬럼 추가
ALTER TABLE analytics_events
    ADD COLUMN IF NOT EXISTS client_event_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS event_seq INT,
    ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_analytics_events_svc_created
    ON analytics_events (service_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_events_svc_name_created
    ON analytics_events (service_id, event_name, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_events_svc_visitor_occurred
    ON analytics_events (service_id, visitor_id, occurred_at ASC, id ASC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_analytics_events_idempotency
    ON analytics_events (service_id, client_event_id)
    WHERE client_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS analytics_daily_rollups (
    event_date_kst DATE NOT NULL,
    service_id VARCHAR(64) NOT NULL,
    env VARCHAR(16) NOT NULL DEFAULT 'prod',
    event_name VARCHAR(64) NOT NULL,
    utm_source VARCHAR(128) NOT NULL DEFAULT '(direct)',
    total_events BIGINT NOT NULL DEFAULT 0,
    unique_visitors BIGINT NOT NULL DEFAULT 0,
    unique_sessions BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (event_date_kst, service_id, env, event_name, utm_source)
);

CREATE OR REPLACE VIEW v_analytics_daily_summary AS
SELECT
    (occurred_at AT TIME ZONE 'Asia/Seoul')::date AS event_date_kst,
    service_id,
    event_name,
    COUNT(*) AS total_events,
    COUNT(DISTINCT visitor_id) AS unique_visitors,
    COUNT(DISTINCT session_id) AS unique_sessions
FROM analytics_events
WHERE env = 'prod' AND is_bot = FALSE
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 2 ASC, 4 DESC;
