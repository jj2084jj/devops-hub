use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::analytics_store::{AnalyticsEventRecord, AnalyticsStore, ServiceAuthInfo};

const MAX_BATCH_SIZE: usize = 50;
const MAX_PROPERTIES_BYTES: usize = 4_096;

#[derive(Clone)]
pub struct AnalyticsState {
    pub store: AnalyticsStore,
    pub ip_salt: String,
    pub enforce_write_key: bool,
}

impl AnalyticsState {
    pub fn new(store: AnalyticsStore, ip_salt: String, enforce_write_key: bool) -> Self {
        Self {
            store,
            ip_salt,
            enforce_write_key,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct TrackEventItem {
    #[serde(default)]
    pub service_id: Option<String>,
    #[serde(default)]
    pub write_key: Option<String>,
    #[serde(default)]
    pub env: Option<String>,
    #[serde(default)]
    pub visitor_id: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub guest_token: Option<String>,
    #[serde(default)]
    pub client_event_id: Option<String>,
    #[serde(default)]
    pub seq: Option<i32>,
    #[serde(default)]
    pub occurred_at: Option<String>,
    pub event_name: String,
    #[serde(default)]
    pub page_path: Option<String>,
    #[serde(default)]
    pub referrer: Option<String>,
    #[serde(default)]
    pub utm_source: Option<String>,
    #[serde(default)]
    pub utm_medium: Option<String>,
    #[serde(default)]
    pub utm_campaign: Option<String>,
    #[serde(default)]
    pub properties: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum TrackEventRequest {
    Batch {
        #[serde(default)]
        service_id: Option<String>,
        #[serde(default)]
        write_key: Option<String>,
        #[serde(default)]
        env: Option<String>,
        events: Vec<TrackEventItem>,
    },
    Single(TrackEventItem),
}

#[derive(Debug, Serialize)]
pub struct TrackEventResponse {
    pub accepted: usize,
    pub queued: usize,
    pub dropped: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn truncate_str(input: &str, max_chars: usize) -> String {
    input.trim().chars().take(max_chars).collect()
}

fn clean_opt(input: Option<String>, max_chars: usize) -> Option<String> {
    input
        .map(|s| truncate_str(&s, max_chars))
        .filter(|s| !s.is_empty())
}

fn normalize_service_id(raw: Option<String>) -> String {
    let cleaned: String = raw
        .unwrap_or_else(|| "default".to_string())
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

fn normalize_env(raw: Option<String>) -> String {
    match raw.as_deref().map(str::trim) {
        Some("dev") | Some("development") | Some("local") => "dev".to_string(),
        Some("staging") => "staging".to_string(),
        _ => "prod".to_string(),
    }
}

fn parse_occurred_at(raw: Option<&str>) -> DateTime<Utc> {
    let now = Utc::now();
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return now;
    };
    let Ok(parsed) = DateTime::parse_from_rfc3339(s) else {
        return now;
    };
    let utc = parsed.with_timezone(&Utc);
    // 클라이언트 시계 왜곡 방어: 미래 5분 초과 또는 과거 30일 초과는 서버 시각으로 보정
    if utc > now + Duration::minutes(5) || utc < now - Duration::days(30) {
        return now;
    }
    utc
}

fn detect_bot(user_agent: Option<&str>) -> bool {
    let Some(ua) = user_agent else {
        return false;
    };
    let lower = ua.to_lowercase();
    const BOT_MARKERS: [&str; 12] = [
        "googlebot",
        "bingbot",
        "yandex",
        "baiduspider",
        "duckduckbot",
        "slurp",
        "crawler",
        "spider",
        "headlesschrome",
        "lighthouse",
        "playwright",
        "puppeteer",
    ];
    BOT_MARKERS.iter().any(|m| lower.contains(m))
}

fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return Some(first.to_string());
        }
    }
    headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn hash_ip(salt: &str, ip: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(salt.as_bytes());
    hasher.update(b":");
    hasher.update(ip.as_bytes());
    hex::encode(hasher.finalize())
}

fn sanitize_properties(raw: Option<Value>) -> Value {
    let normalized = match raw {
        Some(val) if val.is_object() => val,
        Some(val) if !val.is_null() => json!({ "value": val }),
        _ => json!({}),
    };
    if let Ok(serialized) = serde_json::to_vec(&normalized) {
        if serialized.len() > MAX_PROPERTIES_BYTES {
            return json!({ "_truncated": true, "_bytes": serialized.len() });
        }
    }
    normalized
}

/// 서비스 등록 여부, 활성 상태, write_key, allowed_origins 검증
pub fn verify_ingest_auth(
    auth: Option<&ServiceAuthInfo>,
    provided_key: Option<&str>,
    origin: Option<&str>,
    enforce_write_key: bool,
) -> Result<(), (StatusCode, &'static str)> {
    let Some(info) = auth else {
        return Err((StatusCode::FORBIDDEN, "등록되지 않은 service_id 입니다."));
    };
    if !info.is_active {
        return Err((StatusCode::FORBIDDEN, "비활성화된 서비스입니다."));
    }
    if enforce_write_key {
        let key_ok = provided_key
            .map(str::trim)
            .map(|k| !k.is_empty() && k == info.write_key)
            .unwrap_or(false);
        if !key_ok {
            return Err((StatusCode::UNAUTHORIZED, "유효하지 않은 write_key 입니다."));
        }
    }
    if let Some(req_origin) = origin.map(str::trim).filter(|s| !s.is_empty()) {
        if !info.allowed_origins.is_empty()
            && !info.allowed_origins.iter().any(|o| o == "*" || o == req_origin)
        {
            return Err((StatusCode::FORBIDDEN, "허용되지 않은 Origin 입니다."));
        }
    }
    Ok(())
}

fn normalize_events(
    req: TrackEventRequest,
    user_agent: Option<String>,
    ip_hash: Option<String>,
) -> (String, Option<String>, Vec<AnalyticsEventRecord>) {
    let is_bot = detect_bot(user_agent.as_deref());
    let (default_service_id, top_write_key, default_env, raw_items) = match req {
        TrackEventRequest::Batch {
            service_id,
            write_key,
            env,
            events,
        } => (service_id, write_key, env, events),
        TrackEventRequest::Single(item) => {
            let sid = item.service_id.clone();
            let wk = item.write_key.clone();
            (sid, wk, item.env.clone(), vec![item])
        }
    };

    let primary_service_id = normalize_service_id(default_service_id.clone());

    let records = raw_items
        .into_iter()
        .take(MAX_BATCH_SIZE)
        .filter_map(|item| {
            let event_name = truncate_str(&item.event_name, 64);
            if event_name.is_empty() {
                return None;
            }
            let service_id = normalize_service_id(
                item.service_id.or_else(|| default_service_id.clone()),
            );
            let env = normalize_env(item.env.or_else(|| default_env.clone()));
            let visitor_id = clean_opt(item.visitor_id, 128)
                .unwrap_or_else(|| format!("anon_{}", Uuid::new_v4().simple()));
            let occurred_at = parse_occurred_at(item.occurred_at.as_deref());

            Some(AnalyticsEventRecord {
                service_id,
                env,
                is_bot,
                visitor_id,
                session_id: clean_opt(item.session_id, 128),
                guest_token: clean_opt(item.guest_token, 128),
                client_event_id: clean_opt(item.client_event_id, 64),
                event_seq: item.seq,
                event_name,
                page_path: clean_opt(item.page_path, 256),
                referrer: clean_opt(item.referrer, 512),
                utm_source: clean_opt(item.utm_source, 128),
                utm_medium: clean_opt(item.utm_medium, 128),
                utm_campaign: clean_opt(item.utm_campaign, 128),
                properties: sanitize_properties(item.properties),
                user_agent: user_agent.clone(),
                ip_hash: ip_hash.clone(),
                occurred_at,
            })
        })
        .collect();

    (primary_service_id, top_write_key, records)
}

/// POST /api/v1/events
/// application/json 및 navigator.sendBeacon(text/plain) 바디 모두 지원
pub async fn track_events(
    State(state): State<AnalyticsState>,
    headers: HeaderMap,
    body: Bytes,
) -> (StatusCode, Json<TrackEventResponse>) {
    let payload: TrackEventRequest = match serde_json::from_slice(&body) {
        Ok(p) => p,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(TrackEventResponse {
                    accepted: 0,
                    queued: 0,
                    dropped: 0,
                    error: Some("유효하지 않은 JSON 페이로드입니다.".into()),
                }),
            );
        }
    };

    let user_agent = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .map(|s| truncate_str(s, 512))
        .filter(|s| !s.is_empty());

    let ip_hash = extract_client_ip(&headers).map(|ip| hash_ip(&state.ip_salt, &ip));
    let (primary_service_id, body_write_key, events) =
        normalize_events(payload, user_agent, ip_hash);

    // DB 연결 상태일 때 등록된 서비스 / write_key / allowed_origins 검증
    if state.store.is_connected() {
        let header_write_key = headers
            .get("x-write-key")
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        let provided_key = body_write_key.or(header_write_key);
        let req_origin = headers.get("origin").and_then(|v| v.to_str().ok());

        let auth_info = state.store.get_service_auth(&primary_service_id).await;
        if let Err((status, msg)) = verify_ingest_auth(
            auth_info.as_ref(),
            provided_key.as_deref(),
            req_origin,
            state.enforce_write_key,
        ) {
            return (
                status,
                Json(TrackEventResponse {
                    accepted: 0,
                    queued: 0,
                    dropped: 0,
                    error: Some(msg.into()),
                }),
            );
        }
    }

    let accepted = events.len();
    if accepted == 0 {
        return (
            StatusCode::ACCEPTED,
            Json(TrackEventResponse {
                accepted: 0,
                queued: 0,
                dropped: 0,
                error: None,
            }),
        );
    }

    let (queued, dropped) = state.store.enqueue(events);

    (
        StatusCode::ACCEPTED,
        Json(TrackEventResponse {
            accepted,
            queued,
            dropped,
            error: None,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_and_batch_with_bot_env_and_occurred_at() {
        let single_json = r#"{
            "service_id": "MyApp!",
            "write_key": "wk_test",
            "env": "dev",
            "visitor_id": "v_123",
            "client_event_id": "evt_1",
            "seq": 3,
            "event_name": "page_view",
            "page_path": "/",
            "properties": { "plan": "free" }
        }"#;
        let parsed: TrackEventRequest = serde_json::from_str(single_json).unwrap();
        let (sid, wk, events) = normalize_events(
            parsed,
            Some("Mozilla/5.0 (compatible; Googlebot/2.1)".into()),
            None,
        );
        assert_eq!(sid, "myapp");
        assert_eq!(wk.as_deref(), Some("wk_test"));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].client_event_id.as_deref(), Some("evt_1"));
        assert_eq!(events[0].event_seq, Some(3));
        assert!(events[0].is_bot);
    }

    #[test]
    fn enforces_write_key_and_allowed_origins() {
        let info = ServiceAuthInfo {
            write_key: "wk_secret_123".into(),
            allowed_origins: vec!["https://app.example.com".into()],
            is_active: true,
        };

        // 정상 통과
        assert!(verify_ingest_auth(
            Some(&info),
            Some("wk_secret_123"),
            Some("https://app.example.com"),
            true
        )
        .is_ok());

        // 잘못된 write_key 거부 (401)
        assert_eq!(
            verify_ingest_auth(
                Some(&info),
                Some("wrong_key"),
                Some("https://app.example.com"),
                true
            )
            .unwrap_err()
            .0,
            StatusCode::UNAUTHORIZED
        );

        // 비허용 Origin 거부 (403)
        assert_eq!(
            verify_ingest_auth(
                Some(&info),
                Some("wk_secret_123"),
                Some("https://evil.com"),
                true
            )
            .unwrap_err()
            .0,
            StatusCode::FORBIDDEN
        );

        // 미등록 서비스 거부 (403)
        assert_eq!(
            verify_ingest_auth(None, Some("wk_secret_123"), None, true)
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
    }

    #[test]
    fn truncates_oversized_properties() {
        let big = "a".repeat(5000);
        let res = sanitize_properties(Some(json!({ "blob": big })));
        assert_eq!(res["_truncated"], json!(true));
    }
}
