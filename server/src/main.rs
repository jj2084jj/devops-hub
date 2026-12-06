mod admin_controller;
mod analytics_controller;
mod analytics_store;

use axum::{
    extract::DefaultBodyLimit,
    http::{
        header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE},
        HeaderName, HeaderValue, Method,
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
    Json(json!({ "status": "ok", "service": "my-cms-server" }))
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
                .unwrap_or_else(|_| "info,my_cms_server=debug".into()),
        )
        .init();

    let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://mycms:localdevpassword@localhost:5432/my_cms_db".to_string()
    });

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
            warn!("PostgreSQL 연결 실패 (무상태 폴백 모드로 기동): {}", err);
            None
        }
    };

    let store = AnalyticsStore::new(pg_pool);
    if let Err(err) = store.ensure_schema().await {
        warn!("CMS 스키마 초기화 실패: {}", err);
    } else if store.is_connected() {
        info!("My CMS 스키마 준비 완료");
    }

    let ip_salt = std::env::var("ANALYTICS_IP_SALT")
        .unwrap_or_else(|_| "change-me-in-production-salt".to_string());
    let analytics_state = AnalyticsState::new(store.clone(), ip_salt);

    let admin_password = std::env::var("ADMIN_PASSWORD")
        .unwrap_or_else(|_| "admin1234".to_string());
    let admin_session_secret = std::env::var("ADMIN_SESSION_SECRET")
        .unwrap_or_else(|_| "change-me-session-secret".to_string());
    let cookie_secure = std::env::var("ADMIN_COOKIE_SECURE")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(false);
    let admin_state = AdminState::new(
        store.clone(),
        admin_password,
        admin_session_secret,
        cookie_secure,
    );

    let public_routes = Router::new()
        .route("/api/v1/health", get(health))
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
    info!("My CMS 범용 서버 시작: http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("포트 바인딩 실패");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("서버 실행 오류");

    store.shutdown().await;
}
