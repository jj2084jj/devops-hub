use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::analytics_store::{AnalyticsEventRecord, AnalyticsStore};

const MAX_BATCH_SIZE: usize = 50;
const MAX_PROPERTIES_BYTES: usize = 4_096;

#[derive(Clone)]
pub struct AnalyticsState {
    pub store: AnalyticsStore,
    pub ip_salt: String,
}

impl AnalyticsState {
    pub fn new(store: AnalyticsStore, ip_salt: String) -> Self {
        Self { store, ip_salt }
    }
}

#[derive(Debug, Deserialize)]
pub struct TrackEventItem {
    #[serde(default)]
    pub service_id: Option<String>,
    #[serde(default)]
    pub env: Option<String>,
    #[serde(default)]
    pub visitor_id: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub guest_token: Option<String>,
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

fn normalize_events(
    req: TrackEventRequest,
    user_agent: Option<String>,
    ip_hash: Option<String>,
) -> Vec<AnalyticsEventRecord> {
    let is_bot = detect_bot(user_agent.as_deref());
    let (default_service_id, default_env, raw_items) = match req {
        TrackEventRequest::Batch {
            service_id,
            env,
            events,
        } => (service_id, env, events),
        TrackEventRequest::Single(item) => (None, None, vec![item]),
    };

    raw_items
        .into_iter()
        .take(MAX_BATCH_SIZE)
        .filter_map(|item| {
            let event_name = truncate_str(&item.event_name, 64);
            if event_name.is_empty() {
                return None;
            }
            let service_id = normalize_service_id(item.service_id.or_else(|| default_service_id.clone()));
            let env = normalize_env(item.env.or_else(|| default_env.clone()));
            let visitor_id = clean_opt(item.visitor_id, 128)
                .unwrap_or_else(|| format!("anon_{}", Uuid::new_v4().simple()));

            Some(AnalyticsEventRecord {
                service_id,
                env,
                is_bot,
                visitor_id,
                session_id: clean_opt(item.session_id, 128),
                guest_token: clean_opt(item.guest_token, 128),
                event_name,
                page_path: clean_opt(item.page_path, 256),
                referrer: clean_opt(item.referrer, 512),
                utm_source: clean_opt(item.utm_source, 128),
                utm_medium: clean_opt(item.utm_medium, 128),
                utm_campaign: clean_opt(item.utm_campaign, 128),
                properties: sanitize_properties(item.properties),
                user_agent: user_agent.clone(),
                ip_hash: ip_hash.clone(),
            })
        })
        .collect()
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
    let events = normalize_events(payload, user_agent, ip_hash);
    let accepted = events.len();

    if accepted == 0 {
        return (
            StatusCode::ACCEPTED,
            Json(TrackEventResponse {
                accepted: 0,
                queued: 0,
                dropped: 0,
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
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_and_batch_with_bot_and_env() {
        let single_json = r#"{
            "service_id": "MyApp!",
            "env": "dev",
            "visitor_id": "v_123",
            "event_name": "page_view",
            "page_path": "/",
            "properties": { "plan": "free" }
        }"#;
        let parsed: TrackEventRequest = serde_json::from_str(single_json).unwrap();
        let events = normalize_events(
            parsed,
            Some("Mozilla/5.0 (compatible; Googlebot/2.1)".into()),
            None,
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].service_id, "myapp");
        assert_eq!(events[0].env, "dev");
        assert!(events[0].is_bot);

        let batch_json = r#"{
            "service_id": "service-b",
            "events": [
                { "event_name": "card_created", "visitor_id": "v_1" },
                { "event_name": "   " },
                { "event_name": "share_click" }
            ]
        }"#;
        let parsed: TrackEventRequest = serde_json::from_str(batch_json).unwrap();
        let events = normalize_events(
            parsed,
            Some("Mozilla/5.0 Macintosh".into()),
            Some(hash_ip("salt", "127.0.0.1")),
        );
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].service_id, "service-b");
        assert_eq!(events[0].env, "prod");
        assert!(!events[0].is_bot);
        assert!(events[1].visitor_id.starts_with("anon_"));
        assert_eq!(events[0].ip_hash.as_ref().unwrap().len(), 64);
    }

    #[test]
    fn truncates_oversized_properties() {
        let big = "a".repeat(5000);
        let res = sanitize_properties(Some(json!({ "blob": big })));
        assert_eq!(res["_truncated"], json!(true));
    }
}
