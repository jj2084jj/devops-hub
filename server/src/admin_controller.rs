use axum::{
    extract::{Path, Query, State},
    http::{header::SET_COOKIE, HeaderMap, HeaderValue, StatusCode},
    response::IntoResponse,
    Json,
};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

use crate::analytics_store::{
    AnalyticsStore, EventLogRow, FunnelResponse, PortfolioOverview, ServiceOverview, ServiceRecord,
};

const SESSION_COOKIE_NAME: &str = "cms_session";
const SESSION_TTL_SECS: i64 = 7 * 24 * 60 * 60;

#[derive(Clone)]
pub struct AdminState {
    pub store: AnalyticsStore,
    pub admin_password: String,
    pub session_secret: String,
    pub cookie_secure: bool,
}

impl AdminState {
    pub fn new(
        store: AnalyticsStore,
        admin_password: String,
        session_secret: String,
        cookie_secure: bool,
    ) -> Self {
        Self {
            store,
            admin_password,
            session_secret,
            cookie_secure,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub password: String,
}

#[derive(Debug, Serialize)]
pub struct AuthStatusResponse {
    pub authenticated: bool,
    pub db_connected: bool,
}

#[derive(Debug, Deserialize)]
pub struct OverviewQuery {
    pub days: Option<i32>,
    pub env: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FunnelQuery {
    pub days: Option<i32>,
    pub env: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EventsQuery {
    pub event_name: Option<String>,
    pub visitor_id: Option<String>,
    pub env: Option<String>,
    pub include_bots: Option<bool>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertServiceRequest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub write_key: Option<String>,
    #[serde(default)]
    pub allowed_origins: Option<Vec<String>>,
    #[serde(default)]
    pub funnel_steps: Option<Vec<String>>,
    #[serde(default)]
    pub config: Option<Value>,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

fn default_true() -> bool {
    true
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn sign_token(secret: &str, exp_unix: i64) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(b"devops-hub-admin-v1:");
    mac.update(exp_unix.to_string().as_bytes());
    let sig = hex::encode(mac.finalize().into_bytes());
    format!("{}.{}", exp_unix, sig)
}

fn verify_token(secret: &str, token: &str) -> bool {
    let Some((exp_str, sig)) = token.split_once('.') else {
        return false;
    };
    let Ok(exp_unix) = exp_str.parse::<i64>() else {
        return false;
    };
    if Utc::now().timestamp() > exp_unix {
        return false;
    }
    let expected = sign_token(secret, exp_unix);
    constant_time_eq(expected.as_bytes(), format!("{}.{}", exp_unix, sig).as_bytes())
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let cookie_header = headers.get("cookie")?.to_str().ok()?;
    for pair in cookie_header.split(';') {
        let trimmed = pair.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim());
            }
        }
    }
    None
}

fn is_authorized(state: &AdminState, headers: &HeaderMap) -> bool {
    if let Some(key) = headers.get("x-admin-key").and_then(|v| v.to_str().ok()) {
        if key == state.admin_password {
            return true;
        }
    }
    if let Some(token) = extract_cookie(headers, SESSION_COOKIE_NAME) {
        return verify_token(&state.session_secret, token);
    }
    false
}

fn unauthorized() -> (StatusCode, Json<Value>) {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "관리자 인증이 필요합니다." })),
    )
}

fn normalize_env_filter(raw: Option<String>) -> String {
    match raw.as_deref() {
        Some("dev") => "dev".to_string(),
        Some("staging") => "staging".to_string(),
        Some("all") => "all".to_string(),
        _ => "prod".to_string(),
    }
}

fn normalize_days(raw: Option<i32>) -> i32 {
    raw.unwrap_or(7).clamp(1, 90)
}

fn validate_slug(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub async fn admin_login(
    State(state): State<AdminState>,
    Json(req): Json<LoginRequest>,
) -> impl IntoResponse {
    if req.password != state.admin_password {
        return (
            StatusCode::UNAUTHORIZED,
            HeaderMap::new(),
            Json(json!({ "error": "비밀번호가 올바르지 않습니다." })),
        );
    }

    let exp = Utc::now().timestamp() + SESSION_TTL_SECS;
    let token = sign_token(&state.session_secret, exp);
    let secure_attr = if state.cookie_secure { "; Secure" } else { "" };
    let cookie_val = format!(
        "{}={}; HttpOnly; SameSite=Lax; Path=/; Max-Age={}{}",
        SESSION_COOKIE_NAME, token, SESSION_TTL_SECS, secure_attr
    );

    let mut headers = HeaderMap::new();
    if let Ok(hv) = HeaderValue::from_str(&cookie_val) {
        headers.insert(SET_COOKIE, hv);
    }

    (
        StatusCode::OK,
        headers,
        Json(json!({
            "authenticated": true,
            "db_connected": state.store.is_connected()
        })),
    )
}

pub async fn admin_logout(State(state): State<AdminState>) -> impl IntoResponse {
    let secure_attr = if state.cookie_secure { "; Secure" } else { "" };
    let cookie_val = format!(
        "{}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{}",
        SESSION_COOKIE_NAME, secure_attr
    );
    let mut headers = HeaderMap::new();
    if let Ok(hv) = HeaderValue::from_str(&cookie_val) {
        headers.insert(SET_COOKIE, hv);
    }
    (
        StatusCode::OK,
        headers,
        Json(json!({ "authenticated": false })),
    )
}

pub async fn admin_me(
    State(state): State<AdminState>,
    headers: HeaderMap,
) -> Json<AuthStatusResponse> {
    Json(AuthStatusResponse {
        authenticated: is_authorized(&state, &headers),
        db_connected: state.store.is_connected(),
    })
}

pub async fn admin_portfolio_overview(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Query(q): Query<OverviewQuery>,
) -> Result<Json<PortfolioOverview>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    let days = normalize_days(q.days);
    let env = normalize_env_filter(q.env);
    state
        .store
        .get_portfolio_overview(days, &env)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

pub async fn admin_list_services(
    State(state): State<AdminState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ServiceRecord>>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    state
        .store
        .list_services()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

pub async fn admin_upsert_service(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Json(req): Json<UpsertServiceRequest>,
) -> Result<Json<ServiceRecord>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    let Some(id) = validate_slug(&req.id) else {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "유효한 service id(영문/숫자/-/_)를 입력하세요." })),
        ));
    };
    let name: String = req.name.trim().chars().take(128).collect();
    if name.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "서비스 이름을 입력하세요." })),
        ));
    }

    let write_key = req
        .write_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("wk_{}_{}", id, &Uuid::new_v4().simple().to_string()[..12]));

    let allowed_origins = Value::Array(
        req.allowed_origins
            .unwrap_or_else(|| vec!["http://localhost:5173".to_string()])
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(20)
            .map(Value::String)
            .collect(),
    );

    let steps: Vec<Value> = req
        .funnel_steps
        .unwrap_or_else(|| vec!["page_view".to_string()])
        .into_iter()
        .filter_map(|s| validate_slug(&s))
        .take(8)
        .map(Value::String)
        .collect();
    if steps.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "퍼널 단계는 최소 1개 이상의 유효한 이벤트명이 필요합니다." })),
        ));
    }
    let funnel_steps = Value::Array(steps);
    let config = req.config.unwrap_or_else(|| json!({}));

    state
        .store
        .upsert_service(
            &id,
            &name,
            &write_key,
            &allowed_origins,
            &funnel_steps,
            &config,
            req.is_active,
        )
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

pub async fn admin_service_overview(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Path(service_id): Path<String>,
    Query(q): Query<OverviewQuery>,
) -> Result<Json<ServiceOverview>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    let days = normalize_days(q.days);
    let env = normalize_env_filter(q.env);
    state
        .store
        .get_service_overview(&service_id, days, &env)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

pub async fn admin_service_funnel(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Path(service_id): Path<String>,
    Query(q): Query<FunnelQuery>,
) -> Result<Json<FunnelResponse>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    let days = normalize_days(q.days);
    let env = normalize_env_filter(q.env);
    let strict = q.mode.as_deref() != Some("loose");
    state
        .store
        .get_service_funnel(&service_id, days, &env, strict)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

pub async fn admin_service_events(
    State(state): State<AdminState>,
    headers: HeaderMap,
    Path(service_id): Path<String>,
    Query(q): Query<EventsQuery>,
) -> Result<Json<Vec<EventLogRow>>, (StatusCode, Json<Value>)> {
    if !is_authorized(&state, &headers) {
        return Err(unauthorized());
    }
    let env = normalize_env_filter(q.env);
    let include_bots = q.include_bots.unwrap_or(false);
    let limit = q.limit.unwrap_or(100);
    let event_name = q.event_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let visitor_id = q.visitor_id.as_deref().map(str::trim).filter(|s| !s.is_empty());

    state
        .store
        .list_recent_events(&service_id, event_name, visitor_id, &env, include_bots, limit)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_verifies_session_token() {
        let exp = Utc::now().timestamp() + 3600;
        let token = sign_token("my-secret", exp);
        assert!(verify_token("my-secret", &token));
        assert!(!verify_token("wrong-secret", &token));

        let expired = sign_token("my-secret", Utc::now().timestamp() - 10);
        assert!(!verify_token("my-secret", &expired));
    }
}
