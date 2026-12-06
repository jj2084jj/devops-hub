use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, QueryBuilder};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;
use tracing::{info, warn};

const QUEUE_CAPACITY: usize = 10_000;
const BATCH_MAX_SIZE: usize = 100;
const FLUSH_INTERVAL_MS: u64 = 1_000;
const AUTH_CACHE_MAX_ENTRIES: usize = 1_000;
const AUTH_CACHE_TTL_POSITIVE: Duration = Duration::from_secs(30);
const AUTH_CACHE_TTL_NEGATIVE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct AnalyticsEventRecord {
    pub service_id: String,
    pub env: String,
    pub is_bot: bool,
    pub visitor_id: String,
    pub session_id: Option<String>,
    pub guest_token: Option<String>,
    pub client_event_id: Option<String>,
    pub event_seq: Option<i32>,
    pub event_name: String,
    pub page_path: Option<String>,
    pub referrer: Option<String>,
    pub utm_source: Option<String>,
    pub utm_medium: Option<String>,
    pub utm_campaign: Option<String>,
    pub properties: Value,
    pub user_agent: Option<String>,
    pub ip_hash: Option<String>,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct ServiceAuthInfo {
    pub write_key: String,
    pub allowed_origins: Vec<String>,
    pub is_active: bool,
}

#[derive(Clone)]
struct CachedServiceAuth {
    info: Option<ServiceAuthInfo>,
    cached_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ServiceRecord {
    pub id: String,
    pub name: String,
    pub write_key: String,
    pub allowed_origins: Value,
    pub funnel_steps: Value,
    pub config: Value,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServicePortfolioCard {
    pub id: String,
    pub name: String,
    pub is_active: bool,
    pub today_uv: i64,
    pub yesterday_uv: i64,
    pub period_uv: i64,
    pub period_events: i64,
    pub last_event_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortfolioOverview {
    pub days: i32,
    pub env: String,
    pub total_services: usize,
    pub total_uv: i64,
    pub total_events: i64,
    pub dropped_events: u64,
    pub services: Vec<ServicePortfolioCard>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DailySeriesPoint {
    pub event_date_kst: NaiveDate,
    pub total_events: i64,
    pub unique_visitors: i64,
    pub unique_sessions: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct NamedCount {
    pub label: String,
    pub total_events: i64,
    pub unique_visitors: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServiceOverview {
    pub service_id: String,
    pub days: i32,
    pub env: String,
    pub total_events: i64,
    pub unique_visitors: i64,
    pub unique_sessions: i64,
    pub daily_series: Vec<DailySeriesPoint>,
    pub top_events: Vec<NamedCount>,
    pub top_utm_sources: Vec<NamedCount>,
    pub top_referrers: Vec<NamedCount>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunnelStepResult {
    pub step: String,
    pub visitors: i64,
    pub conversion_from_first: f64,
    pub conversion_from_prev: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunnelResponse {
    pub service_id: String,
    pub days: i32,
    pub env: String,
    pub mode: String,
    pub steps: Vec<FunnelStepResult>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EventLogRow {
    pub id: i64,
    pub service_id: String,
    pub env: String,
    pub is_bot: bool,
    pub visitor_id: String,
    pub session_id: Option<String>,
    pub guest_token: Option<String>,
    pub event_name: String,
    pub page_path: Option<String>,
    pub referrer: Option<String>,
    pub utm_source: Option<String>,
    pub utm_medium: Option<String>,
    pub utm_campaign: Option<String>,
    pub properties: Value,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone)]
pub struct AnalyticsStore {
    pool: Option<PgPool>,
    tx: Arc<RwLock<Option<mpsc::Sender<AnalyticsEventRecord>>>>,
    dropped_events: Arc<AtomicU64>,
    failed_batches: Arc<AtomicU64>,
    worker_handle: Arc<Mutex<Option<JoinHandle<()>>>>,
    auth_cache: Arc<RwLock<HashMap<String, CachedServiceAuth>>>,
}

impl AnalyticsStore {
    pub fn new(pool: Option<PgPool>) -> Self {
        let dropped_events = Arc::new(AtomicU64::new(0));
        let failed_batches = Arc::new(AtomicU64::new(0));
        let auth_cache = Arc::new(RwLock::new(HashMap::new()));
        if let Some(pg_pool) = pool.clone() {
            let (tx, rx) = mpsc::channel::<AnalyticsEventRecord>(QUEUE_CAPACITY);
            let handle = tokio::spawn(run_batch_worker(
                pg_pool,
                rx,
                dropped_events.clone(),
                failed_batches.clone(),
            ));
            Self {
                pool,
                tx: Arc::new(RwLock::new(Some(tx))),
                dropped_events,
                failed_batches,
                worker_handle: Arc::new(Mutex::new(Some(handle))),
                auth_cache,
            }
        } else {
            Self {
                pool: None,
                tx: Arc::new(RwLock::new(None)),
                dropped_events,
                failed_batches,
                worker_handle: Arc::new(Mutex::new(None)),
                auth_cache,
            }
        }
    }

    /// 최대 1,000건 상한 TTL 캐시로 서비스 인증 정보 조회 (미등록 서비스는 5초 짧은 음수 캐시)
    pub async fn get_service_auth(&self, service_id: &str) -> Option<ServiceAuthInfo> {
        if let Ok(cache) = self.auth_cache.read() {
            if let Some(entry) = cache.get(service_id) {
                let ttl = if entry.info.is_some() {
                    AUTH_CACHE_TTL_POSITIVE
                } else {
                    AUTH_CACHE_TTL_NEGATIVE
                };
                if entry.cached_at.elapsed() < ttl {
                    return entry.info.clone();
                }
            }
        }

        let pool = self.pool.as_ref()?;
        let row: Option<(String, Value, bool)> = sqlx::query_as(
            "SELECT write_key, allowed_origins, is_active FROM services WHERE id = $1",
        )
        .bind(service_id)
        .fetch_optional(pool)
        .await
        .ok()?;

        let info = row.map(|(write_key, origins_val, is_active)| {
            let allowed_origins: Vec<String> =
                serde_json::from_value(origins_val).unwrap_or_default();
            ServiceAuthInfo {
                write_key,
                allowed_origins,
                is_active,
            }
        });

        if let Ok(mut cache) = self.auth_cache.write() {
            if cache.len() >= AUTH_CACHE_MAX_ENTRIES {
                cache.retain(|_, v| {
                    let ttl = if v.info.is_some() {
                        AUTH_CACHE_TTL_POSITIVE
                    } else {
                        AUTH_CACHE_TTL_NEGATIVE
                    };
                    v.cached_at.elapsed() < ttl
                });
                if cache.len() >= AUTH_CACHE_MAX_ENTRIES {
                    if let Some(oldest_key) = cache
                        .iter()
                        .min_by_key(|(_, v)| v.cached_at)
                        .map(|(k, _)| k.clone())
                    {
                        cache.remove(&oldest_key);
                    }
                }
            }
            cache.insert(
                service_id.to_string(),
                CachedServiceAuth {
                    info: info.clone(),
                    cached_at: Instant::now(),
                },
            );
        }
        info
    }

    pub fn is_connected(&self) -> bool {
        self.pool.is_some()
    }

    pub fn dropped_count(&self) -> u64 {
        self.dropped_events.load(Ordering::Relaxed)
    }

    pub fn failed_batches_count(&self) -> u64 {
        self.failed_batches.load(Ordering::Relaxed)
    }

    /// Readiness 프로브용 실제 DB SELECT 1 헬스체크
    pub async fn ping_db(&self) -> bool {
        let Some(ref pool) = self.pool else {
            return false;
        };
        sqlx::query_scalar::<_, i32>("SELECT 1")
            .fetch_one(pool)
            .await
            .is_ok()
    }

    /// 001 마이그레이션 멱등 초기화
    pub async fn ensure_schema(&self) -> Result<(), sqlx::Error> {
        let Some(ref pool) = self.pool else {
            return Ok(());
        };
        sqlx::raw_sql(include_str!("../migrations/001_init_cms.sql"))
            .execute(pool)
            .await?;
        Ok(())
    }

    /// 논블로킹 인메모리 큐 적재 (큐 포화 시 본 서비스 보호를 위해 Drop)
    pub fn enqueue(&self, events: Vec<AnalyticsEventRecord>) -> (usize, usize) {
        let sender = self.tx.read().ok().and_then(|g| g.clone());
        let Some(tx) = sender else {
            return (0, events.len());
        };

        let mut queued = 0usize;
        let mut dropped = 0usize;
        for ev in events {
            match tx.try_send(ev) {
                Ok(_) => queued += 1,
                Err(_) => {
                    dropped += 1;
                    self.dropped_events.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        if dropped > 0 {
            warn!(
                "analytics 큐 포화로 {}건 드롭 (누적 드롭: {})",
                dropped,
                self.dropped_count()
            );
        }
        (queued, dropped)
    }

    /// Graceful Shutdown: 송신단을 닫고 배치 워커가 잔여 이벤트를 Flush할 때까지 최대 5초 대기
    pub async fn shutdown(&self) {
        if let Ok(mut guard) = self.tx.write() {
            guard.take();
        }
        let handle = {
            let mut guard = self.worker_handle.lock().await;
            guard.take()
        };
        if let Some(h) = handle {
            match tokio::time::timeout(Duration::from_secs(5), h).await {
                Ok(_) => info!("analytics 배치 워커 정상 종료 및 잔여 이벤트 Flush 완료"),
                Err(_) => warn!("analytics 배치 워커 종료 타임아웃 (5s)"),
            }
        }
    }

    // ---------------- Admin Services CRUD ----------------

    pub async fn list_services(&self) -> Result<Vec<ServiceRecord>, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        sqlx::query_as::<_, ServiceRecord>(
            r#"
            SELECT id, name, write_key, allowed_origins, funnel_steps, config,
                   is_active, created_at, updated_at
            FROM services
            ORDER BY created_at ASC
            "#,
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())
    }

    pub async fn get_service(&self, id: &str) -> Result<Option<ServiceRecord>, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        sqlx::query_as::<_, ServiceRecord>(
            r#"
            SELECT id, name, write_key, allowed_origins, funnel_steps, config,
                   is_active, created_at, updated_at
            FROM services
            WHERE id = $1
            "#,
        )
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())
    }

    pub async fn upsert_service(
        &self,
        id: &str,
        name: &str,
        write_key: &str,
        allowed_origins: &Value,
        funnel_steps: &Value,
        config: &Value,
        is_active: bool,
    ) -> Result<ServiceRecord, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        let saved = sqlx::query_as::<_, ServiceRecord>(
            r#"
            INSERT INTO services (
                id, name, write_key, allowed_origins, funnel_steps, config, is_active
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (id) DO UPDATE
            SET name = EXCLUDED.name,
                write_key = EXCLUDED.write_key,
                allowed_origins = EXCLUDED.allowed_origins,
                funnel_steps = EXCLUDED.funnel_steps,
                config = EXCLUDED.config,
                is_active = EXCLUDED.is_active,
                updated_at = NOW()
            RETURNING id, name, write_key, allowed_origins, funnel_steps, config,
                      is_active, created_at, updated_at
            "#,
        )
        .bind(id)
        .bind(name)
        .bind(write_key)
        .bind(allowed_origins)
        .bind(funnel_steps)
        .bind(config)
        .bind(is_active)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

        if let Ok(mut cache) = self.auth_cache.write() {
            cache.remove(id);
        }
        Ok(saved)
    }

    // ---------------- Admin Analytics Queries ----------------

    pub async fn get_portfolio_overview(
        &self,
        days: i32,
        env: &str,
    ) -> Result<PortfolioOverview, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        let services = self.list_services().await?;

        #[derive(FromRow)]
        struct SvcAgg {
            service_id: String,
            today_uv: i64,
            yesterday_uv: i64,
            period_uv: i64,
            period_events: i64,
            last_event_at: Option<DateTime<Utc>>,
        }

        let aggs = sqlx::query_as::<_, SvcAgg>(
            r#"
            SELECT
                service_id,
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date = (NOW() AT TIME ZONE 'Asia/Seoul')::date
                ) AS today_uv,
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date = ((NOW() AT TIME ZONE 'Asia/Seoul')::date - INTERVAL '1 day')::date
                ) AS yesterday_uv,
                COUNT(DISTINCT visitor_id) AS period_uv,
                COUNT(*) AS period_events,
                MAX(created_at) AS last_event_at
            FROM analytics_events
            WHERE created_at >= NOW() - make_interval(days => $1)
              AND ($2 = 'all' OR env = $2)
              AND is_bot = FALSE
            GROUP BY service_id
            "#,
        )
        .bind(days)
        .bind(env)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let mut agg_map: HashMap<String, SvcAgg> = HashMap::new();
        for a in aggs {
            agg_map.insert(a.service_id.clone(), a);
        }

        let mut cards = Vec::with_capacity(services.len());
        let mut total_uv = 0i64;
        let mut total_events = 0i64;

        for svc in &services {
            let agg = agg_map.get(&svc.id);
            let card = ServicePortfolioCard {
                id: svc.id.clone(),
                name: svc.name.clone(),
                is_active: svc.is_active,
                today_uv: agg.map(|a| a.today_uv).unwrap_or(0),
                yesterday_uv: agg.map(|a| a.yesterday_uv).unwrap_or(0),
                period_uv: agg.map(|a| a.period_uv).unwrap_or(0),
                period_events: agg.map(|a| a.period_events).unwrap_or(0),
                last_event_at: agg.and_then(|a| a.last_event_at),
            };
            total_uv += card.period_uv;
            total_events += card.period_events;
            cards.push(card);
        }

        Ok(PortfolioOverview {
            days,
            env: env.to_string(),
            total_services: services.len(),
            total_uv,
            total_events,
            dropped_events: self.dropped_count(),
            services: cards,
        })
    }

    pub async fn get_service_overview(
        &self,
        service_id: &str,
        days: i32,
        env: &str,
    ) -> Result<ServiceOverview, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;

        let (total_events, unique_visitors, unique_sessions): (i64, i64, i64) = sqlx::query_as(
            r#"
            SELECT
                COUNT(*) AS total_events,
                COUNT(DISTINCT visitor_id) AS unique_visitors,
                COUNT(DISTINCT session_id) AS unique_sessions
            FROM analytics_events
            WHERE service_id = $1
              AND created_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

        let daily_series = sqlx::query_as::<_, DailySeriesPoint>(
            r#"
            SELECT
                (created_at AT TIME ZONE 'Asia/Seoul')::date AS event_date_kst,
                COUNT(*) AS total_events,
                COUNT(DISTINCT visitor_id) AS unique_visitors,
                COUNT(DISTINCT session_id) AS unique_sessions
            FROM analytics_events
            WHERE service_id = $1
              AND created_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
            GROUP BY 1
            ORDER BY 1 ASC
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let top_events = sqlx::query_as::<_, NamedCount>(
            r#"
            SELECT
                event_name AS label,
                COUNT(*) AS total_events,
                COUNT(DISTINCT visitor_id) AS unique_visitors
            FROM analytics_events
            WHERE service_id = $1
              AND created_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
            GROUP BY 1
            ORDER BY 2 DESC
            LIMIT 15
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let top_utm_sources = sqlx::query_as::<_, NamedCount>(
            r#"
            SELECT
                COALESCE(NULLIF(utm_source, ''), '(direct)') AS label,
                COUNT(*) AS total_events,
                COUNT(DISTINCT visitor_id) AS unique_visitors
            FROM analytics_events
            WHERE service_id = $1
              AND created_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
            GROUP BY 1
            ORDER BY 3 DESC
            LIMIT 10
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let top_referrers = sqlx::query_as::<_, NamedCount>(
            r#"
            SELECT
                COALESCE(NULLIF(referrer, ''), '(direct)') AS label,
                COUNT(*) AS total_events,
                COUNT(DISTINCT visitor_id) AS unique_visitors
            FROM analytics_events
            WHERE service_id = $1
              AND created_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
            GROUP BY 1
            ORDER BY 3 DESC
            LIMIT 10
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(ServiceOverview {
            service_id: service_id.to_string(),
            days,
            env: env.to_string(),
            total_events,
            unique_visitors,
            unique_sessions,
            daily_series,
            top_events,
            top_utm_sources,
            top_referrers,
        })
    }

    /// Strict(순서 기반) / Loose(단계별 UV) 퍼널 집계
    pub async fn get_service_funnel(
        &self,
        service_id: &str,
        days: i32,
        env: &str,
        strict: bool,
    ) -> Result<FunnelResponse, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        let service = self
            .get_service(service_id)
            .await?
            .ok_or_else(|| format!("서비스 '{}'를 찾을 수 없습니다.", service_id))?;

        let steps: Vec<String> = serde_json::from_value(service.funnel_steps)
            .unwrap_or_else(|_| vec!["page_view".to_string()]);

        if steps.is_empty() {
            return Ok(FunnelResponse {
                service_id: service_id.to_string(),
                days,
                env: env.to_string(),
                mode: if strict { "strict" } else { "loose" }.to_string(),
                steps: vec![],
            });
        }

        let rows: Vec<(String, String)> = sqlx::query_as(
            r#"
            SELECT visitor_id, event_name
            FROM analytics_events
            WHERE service_id = $1
              AND occurred_at >= NOW() - make_interval(days => $2)
              AND ($3 = 'all' OR env = $3)
              AND is_bot = FALSE
              AND event_name = ANY($4)
            ORDER BY visitor_id ASC, occurred_at ASC, COALESCE(event_seq, 0) ASC, id ASC
            "#,
        )
        .bind(service_id)
        .bind(days)
        .bind(env)
        .bind(&steps)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let counts = compute_funnel_counts(&steps, &rows, strict);
        let first_count = counts.first().copied().unwrap_or(0);

        let mut results = Vec::with_capacity(steps.len());
        for (idx, step) in steps.iter().enumerate() {
            let v = counts[idx];
            let prev = if idx == 0 { v } else { counts[idx - 1] };
            let from_first = if first_count > 0 {
                ((v as f64 / first_count as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };
            let from_prev = if prev > 0 {
                ((v as f64 / prev as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };
            results.push(FunnelStepResult {
                step: step.clone(),
                visitors: v,
                conversion_from_first: from_first,
                conversion_from_prev: from_prev,
            });
        }

        Ok(FunnelResponse {
            service_id: service_id.to_string(),
            days,
            env: env.to_string(),
            mode: if strict { "strict" } else { "loose" }.to_string(),
            steps: results,
        })
    }

    pub async fn list_recent_events(
        &self,
        service_id: &str,
        event_name: Option<&str>,
        visitor_id: Option<&str>,
        env: &str,
        include_bots: bool,
        limit: i64,
    ) -> Result<Vec<EventLogRow>, String> {
        let pool = self.pool.as_ref().ok_or("PostgreSQL 미연결 상태입니다.")?;
        sqlx::query_as::<_, EventLogRow>(
            r#"
            SELECT id, service_id, env, is_bot, visitor_id, session_id, guest_token,
                   event_name, page_path, referrer, utm_source, utm_medium, utm_campaign,
                   properties, user_agent, created_at
            FROM analytics_events
            WHERE service_id = $1
              AND ($2::text IS NULL OR event_name = $2)
              AND ($3::text IS NULL OR visitor_id = $3)
              AND ($4 = 'all' OR env = $4)
              AND ($5 = TRUE OR is_bot = FALSE)
            ORDER BY created_at DESC
            LIMIT $6
            "#,
        )
        .bind(service_id)
        .bind(event_name)
        .bind(visitor_id)
        .bind(env)
        .bind(include_bots)
        .bind(limit.clamp(1, 200))
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())
    }
}

/// 정렬된 (visitor_id, event_name) 스트림에서 Strict(순서 보장) 또는 Loose 퍼널 집계
pub fn compute_funnel_counts(steps: &[String], sorted_rows: &[(String, String)], strict: bool) -> Vec<i64> {
    let mut counts = vec![0i64; steps.len()];
    if steps.is_empty() {
        return counts;
    }

    if strict {
        let mut current_visitor: Option<&str> = None;
        let mut next_step_idx: usize = 0;

        for (visitor, event) in sorted_rows {
            if current_visitor != Some(visitor.as_str()) {
                current_visitor = Some(visitor.as_str());
                next_step_idx = 0;
            }
            if next_step_idx < steps.len() && event == &steps[next_step_idx] {
                counts[next_step_idx] += 1;
                next_step_idx += 1;
            }
        }
    } else {
        let mut step_sets: Vec<HashSet<&str>> = vec![HashSet::new(); steps.len()];
        for (visitor, event) in sorted_rows {
            for (idx, step) in steps.iter().enumerate() {
                if event == step {
                    step_sets[idx].insert(visitor.as_str());
                }
            }
        }
        for (idx, set) in step_sets.into_iter().enumerate() {
            counts[idx] = set.len() as i64;
        }
    }

    counts
}

async fn run_batch_worker(
    pool: PgPool,
    mut rx: mpsc::Receiver<AnalyticsEventRecord>,
    dropped_events: Arc<AtomicU64>,
    failed_batches: Arc<AtomicU64>,
) {
    let mut buffer: Vec<AnalyticsEventRecord> = Vec::with_capacity(BATCH_MAX_SIZE);
    let mut ticker = tokio::time::interval(Duration::from_millis(FLUSH_INTERVAL_MS));

    loop {
        tokio::select! {
            maybe_event = rx.recv() => {
                match maybe_event {
                    Some(ev) => {
                        buffer.push(ev);
                        if buffer.len() >= BATCH_MAX_SIZE {
                            flush_batch(&pool, &mut buffer, &dropped_events, &failed_batches).await;
                        }
                    }
                    None => {
                        flush_batch(&pool, &mut buffer, &dropped_events, &failed_batches).await;
                        break;
                    }
                }
            }
            _ = ticker.tick() => {
                if !buffer.is_empty() {
                    flush_batch(&pool, &mut buffer, &dropped_events, &failed_batches).await;
                }
            }
        }
    }
}

async fn execute_bulk_insert(pool: &PgPool, batch: &[AnalyticsEventRecord]) -> Result<(), sqlx::Error> {
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "INSERT INTO analytics_events (
            service_id, env, is_bot, visitor_id, session_id, guest_token,
            client_event_id, event_seq, event_name, page_path, referrer,
            utm_source, utm_medium, utm_campaign, properties, user_agent, ip_hash, occurred_at
        ) ",
    );

    qb.push_values(batch, |mut b, ev| {
        b.push_bind(&ev.service_id)
            .push_bind(&ev.env)
            .push_bind(ev.is_bot)
            .push_bind(&ev.visitor_id)
            .push_bind(&ev.session_id)
            .push_bind(&ev.guest_token)
            .push_bind(&ev.client_event_id)
            .push_bind(ev.event_seq)
            .push_bind(&ev.event_name)
            .push_bind(&ev.page_path)
            .push_bind(&ev.referrer)
            .push_bind(&ev.utm_source)
            .push_bind(&ev.utm_medium)
            .push_bind(&ev.utm_campaign)
            .push_bind(&ev.properties)
            .push_bind(&ev.user_agent)
            .push_bind(&ev.ip_hash)
            .push_bind(ev.occurred_at);
    });

    qb.push(" ON CONFLICT (service_id, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING");
    qb.build().execute(pool).await?;
    Ok(())
}

async fn flush_batch(
    pool: &PgPool,
    buffer: &mut Vec<AnalyticsEventRecord>,
    dropped_events: &Arc<AtomicU64>,
    failed_batches: &Arc<AtomicU64>,
) {
    if buffer.is_empty() {
        return;
    }
    let batch = std::mem::take(buffer);
    let len = batch.len();

    if let Err(first_err) = execute_bulk_insert(pool, &batch).await {
        warn!("Bulk INSERT 1차 실패 ({}건), 300ms 후 1회 재시도: {}", len, first_err);
        tokio::time::sleep(Duration::from_millis(300)).await;
        if let Err(second_err) = execute_bulk_insert(pool, &batch).await {
            failed_batches.fetch_add(1, Ordering::Relaxed);
            dropped_events.fetch_add(len as u64, Ordering::Relaxed);
            warn!(
                "Bulk INSERT 재시도 최종 실패 ({}건 유실, 누적 실패 배치: {}): {}",
                len,
                failed_batches.load(Ordering::Relaxed),
                second_err
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_funnel_prevents_step_inversion() {
        let steps = vec![
            "page_view".to_string(),
            "card_created".to_string(),
            "share_click".to_string(),
        ];
        // v1: 정상 순서 통과 (page_view -> card_created -> share_click)
        // v2: 1단계 없이 2단계만 찍음 (Strict에서는 0으로 처리되어야 역전 방지)
        // v3: 순서가 뒤바뀜 (card_created -> page_view -> share_click -> Strict에서는 1단계만 통과)
        let rows = vec![
            ("v1".into(), "page_view".into()),
            ("v1".into(), "card_created".into()),
            ("v1".into(), "share_click".into()),
            ("v2".into(), "card_created".into()),
            ("v3".into(), "card_created".into()),
            ("v3".into(), "page_view".into()),
            ("v3".into(), "share_click".into()),
        ];

        let strict = compute_funnel_counts(&steps, &rows, true);
        assert_eq!(strict, vec![2, 1, 1]); // 역전 불가: 2 >= 1 >= 1

        let loose = compute_funnel_counts(&steps, &rows, false);
        assert_eq!(loose, vec![2, 3, 2]); // Loose는 2단계가 1단계보다 커짐
    }
}
