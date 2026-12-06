mod admin_controller;
mod analytics_controller;
mod analytics_store;

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{
        header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE},
        HeaderName, HeaderValue, Method, StatusCode,
    },
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use std::net::SocketAddr;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tracing::{info, warn};

use admin_controller::{
    admin_list_services, admin_login, admin_logout, admin_me, admin_portfolio_overview,
    admin_service_events, admin_service_funnel, admin_service_overview, admin_upsert_service,
    AdminState,
};
use analytics_controller::{track_events, AnalyticsState};
use analytics_store::AnalyticsStore;

fn build_admin_cors() -> CorsLayer {
    let origins_raw = std::env::var("ADMIN_ORIGINS").unwrap_or_else(|_| {
        "http://localhost:5174,http://127.0.0.1:5174,http://localhost:5173,http://127.0.0.1:5173"
            .to_string()
    });
    let origins: Vec<HeaderValue> = origins_raw
        .split(',')
        .filter_map(|s| HeaderValue::from_str(s.trim()).ok())
        .collect();

    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            CONTENT_TYPE,
            ACCEPT,
            AUTHORIZATION,
            HeaderName::from_static("x-admin-key"),
        ])
        .allow_credentials(true)
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "service": "devops-hub-server" }))
}

async fn readiness(State(state): State<AnalyticsState>) -> (StatusCode, Json<serde_json::Value>) {
    let db_ok = state.store.ping_db().await;
    let status = if db_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        status,
        Json(json!({
            "ready": db_ok,
            "db_ok": db_ok,
            "dropped_events": state.store.dropped_count(),
            "failed_batches": state.store.failed_batches_count(),
        })),
    )
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sigterm) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sigterm.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("종료 시그널 수신 — 잔여 이벤트 Flush 후 안전 종료합니다.");
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    dotenvy::from_filename("../.env").ok();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,devops_hub_server=debug".into()),
        )
        .init();

    let cms_env = std::env::var("CMS_ENV").unwrap_or_else(|_| "dev".to_string());
    let is_prod = cms_env == "production" || cms_env == "prod";
    let require_db = is_prod
        || std::env::var("REQUIRE_DB")
            .map(|v| v == "true" || v == "1")
            .unwrap_or(false);

    let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://devopshub:localdevpassword@localhost:5432/devops_hub_db".to_string()
    });

    let ip_salt = std::env::var("ANALYTICS_IP_SALT")
        .unwrap_or_else(|_| "change-me-in-production-salt".to_string());
    let admin_password = std::env::var("ADMIN_PASSWORD")
        .unwrap_or_else(|_| "admin1234".to_string());
    let admin_session_secret = std::env::var("ADMIN_SESSION_SECRET")
        .unwrap_or_else(|_| "change-me-session-secret".to_string());

    // 운영 환경(CMS_ENV=production)에서는 기본 비밀번호·시크릿 사용 시 즉시 기동 거부 (Fail-Fast)
    if is_prod {
        if admin_password == "admin1234" || admin_password.len() < 8 {
            panic!("CMS_ENV=production 에서는 안전한 ADMIN_PASSWORD(8자 이상)를 반드시 설정해야 합니다.");
        }
        if admin_session_secret.starts_with("change-me") || admin_session_secret.len() < 16 {
            panic!("CMS_ENV=production 에서는 안전한 ADMIN_SESSION_SECRET(16자 이상)을 반드시 설정해야 합니다.");
        }
        if ip_salt.starts_with("change-me") {
            panic!("CMS_ENV=production 에서는 안전한 ANALYTICS_IP_SALT를 반드시 설정해야 합니다.");
        }
    } else if admin_password == "admin1234" {
        warn!("개발 기본 ADMIN_PASSWORD('admin1234')로 실행 중입니다. 운영 배포 시 반드시 변경하세요.");
    }

    let pg_pool = match PgPoolOptions::new()
        .max_connections(10)
        .connect(&database_url)
        .await
    {
        Ok(pool) => {
            info!("PostgreSQL 연결 성공");
            Some(pool)
        }
        Err(err) => {
            if require_db {
                panic!("PostgreSQL 연결 실패 (REQUIRE_DB/production 모드에서 기동 중단): {}", err);
            }
            warn!("PostgreSQL 연결 실패 (무상태 폴백 모드로 기동): {}", err);
            None
        }
    };

    let store = AnalyticsStore::new(pg_pool);
    if let Err(err) = store.ensure_schema().await {
        if is_prod {
            panic!("CMS 스키마 초기화 실패 (production 모드에서 기동 중단): {}", err);
        }
        warn!("CMS 스키마 초기화 실패: {}", err);
    } else if store.is_connected() {
        info!("DevOps Hub 스키마 준비 완료");
    }

    let enforce_write_key = std::env::var("ENFORCE_WRITE_KEY")
        .map(|v| v != "false" && v != "0")
        .unwrap_or(true);
    let analytics_state = AnalyticsState::new(store.clone(), ip_salt, enforce_write_key);

    let cookie_secure = std::env::var("ADMIN_COOKIE_SECURE")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(is_prod);
    let admin_state = AdminState::new(
        store.clone(),
        admin_password,
        admin_session_secret,
        cookie_secure,
    );

    let public_routes = Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/ready", get(readiness))
        .route(
            "/api/v1/events",
            post(track_events).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .with_state(analytics_state)
        .layer(CorsLayer::permissive());

    let admin_routes = Router::new()
        .route("/api/v1/admin/auth/login", post(admin_login))
        .route("/api/v1/admin/auth/logout", post(admin_logout))
        .route("/api/v1/admin/auth/me", get(admin_me))
        .route("/api/v1/admin/overview", get(admin_portfolio_overview))
        .route(
            "/api/v1/admin/services",
            get(admin_list_services).post(admin_upsert_service),
        )
        .route(
            "/api/v1/admin/services/:id/overview",
            get(admin_service_overview),
        )
        .route(
            "/api/v1/admin/services/:id/funnel",
            get(admin_service_funnel),
        )
        .route(
            "/api/v1/admin/services/:id/events",
            get(admin_service_events),
        )
        .with_state(admin_state)
        .layer(build_admin_cors());

    let app = Router::new().merge(public_routes).merge(admin_routes);

    let port: u16 = std::env::var("CMS_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8090);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!("DevOps Hub 범용 서버 시작: http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("포트 바인딩 실패");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("서버 실행 오류");

    store.shutdown().await;
}
