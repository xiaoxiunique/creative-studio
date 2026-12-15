//! The HTTP/WebSocket server for 拾帧's creation, ops and account bridges.

pub(crate) mod llm;
pub(crate) mod network;

use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
    Router,
};
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;

#[derive(Clone)]
pub(crate) struct AppState {
    token: String,
    network: network::NetworkDiscovery,
}

/// `GET /api/network` — the bearer token and addresses the phone can use.
pub(crate) async fn api_health() -> Response<Body> {
    json_response(StatusCode::OK, json!({ "ok": true }))
}

pub(crate) fn is_authed(
    state: &AppState,
    headers: &HeaderMap,
    query: &HashMap<String, String>,
) -> bool {
    if state.token.is_empty() {
        return true;
    }

    let bearer = format!("Bearer {}", state.token);
    query.get("token") == Some(&state.token)
        || headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            == Some(bearer.as_str())
}

pub(crate) fn json_response<T: Serialize>(status: StatusCode, value: T) -> Response<Body> {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{\"error\":\"json\"}".to_vec());
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .body(Body::from(body))
        .expect("response builder")
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub async fn run_server(host: &str, port: u16, token: &str) {
    let state = AppState {
        token: token.to_string(),
        network: network::NetworkDiscovery::new(host, port),
    };

    crate::serve::full::push::load_device_tokens();

    let creation = crate::serve::creation::init(
        crate::config::resolve_creation().unwrap_or_else(|e| {
            eprintln!("creation: {e:#}");
            None
        }),
        std::sync::Arc::new(crate::serve::full::push::notify_creation),
    );

    crate::serve::ops::assistant::configure(port, token);
    crate::serve::ops::set_ours(crate::config::ops_plans());
    let ops_enabled = crate::config::ops_enabled();
    if let Some(ops) = crate::serve::ops::init(creation.clone(), ops_enabled) {
        if ops.enabled() {
            crate::serve::ops::hot::spawn_radar(ops.clone());
            crate::serve::ops::spawn_ticker(ops, crate::serve::ops::TICK_EVERY);
        } else {
            eprintln!(
                "ops: 运营时钟已关闭（[ops] enabled = false），不 tick、不跑热点雷达、不发帖"
            );
        }
    }

    // bp runs in its own process group, so take it down before exiting.
    {
        let creation = creation.clone();
        tokio::spawn(async move {
            use tokio::signal::unix::{signal, SignalKind};
            let (Ok(mut term), Ok(mut int), Ok(mut hup)) = (
                signal(SignalKind::terminate()),
                signal(SignalKind::interrupt()),
                signal(SignalKind::hangup()),
            ) else {
                return;
            };
            let signo = tokio::select! {
                _ = term.recv() => libc::SIGTERM,
                _ = int.recv() => libc::SIGINT,
                _ = hup.recv() => libc::SIGHUP,
            };
            if let Some(mgr) = &creation {
                mgr.shutdown();
            }
            std::process::exit(128 + signo);
        });
    }

    let app = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/network", get(network::api_network))
        .route("/api/network/probe", get(network::api_network_probe))
        .route("/api/peek/items", get(crate::serve::peek::api_items))
        .route(
            "/api/peek/items/{id}/v/{n}/{*path}",
            get(crate::serve::peek::api_file),
        )
        .route(
            "/api/sms/requests",
            get(crate::serve::sms::api_list).post(crate::serve::sms::api_create),
        )
        .route("/api/sms/requests/{id}", get(crate::serve::sms::api_get))
        .route(
            "/api/sms/requests/{id}/sent",
            post(crate::serve::sms::api_sent),
        )
        .route(
            "/api/sms/requests/{id}/code",
            post(crate::serve::sms::api_code),
        )
        .route(
            "/api/sms/requests/{id}/cancel",
            post(crate::serve::sms::api_cancel),
        )
        .route("/api/voice/ws", get(crate::serve::voice::websocket))
        .route(
            "/api/push/register",
            post(crate::serve::full::push::api_push_register),
        )
        .route(
            "/api/push/status",
            get(crate::serve::full::push::api_push_status),
        )
        .route(
            "/api/push/test",
            post(crate::serve::full::push::api_push_test),
        )
        .merge(crate::serve::creation::router())
        .merge(crate::serve::ops::router())
        .with_state(state);

    let bind_addr = format!("{host}:{port}");
    let listener = tokio::net::TcpListener::bind(&bind_addr)
        .await
        .unwrap_or_else(|error| panic!("failed to bind {bind_addr}: {error}"));
    let addr = listener
        .local_addr()
        .unwrap_or_else(|_| std::net::SocketAddr::from(([0, 0, 0, 0], port)));

    println!("shizhen-server listening on http://{addr}");
    if token.is_empty() {
        println!("Token auth is disabled. Run without --token only for tests.");
    } else {
        println!("Token auth is enabled.");
    }
    axum::serve(listener, app).await.expect("server failed");
}

/// A bare state for route tests.
#[cfg(test)]
pub(crate) fn test_state(token: &str) -> AppState {
    AppState {
        token: token.to_string(),
        network: network::NetworkDiscovery::new("127.0.0.1", 0),
    }
}
