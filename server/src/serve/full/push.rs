//! APNs push notifications for creation runs, SMS codes and manual tests.
//!
//! Device tokens live in `<config_dir>/agent-port.db`, separate from the hub's.
//! Push needs `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_KEY_PATH`; without them
//! the service still runs and push is silently off.

use axum::{
    body::Body,
    extract::{Json, Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::serve::server::{is_authed, json_response, now_iso, AppState};

static DEVICE_TOKENS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static OTHER_ENV_TOKENS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static APNS_JWT: LazyLock<Mutex<Option<(String, Instant)>>> = LazyLock::new(|| Mutex::new(None));
static DB: LazyLock<Mutex<Option<rusqlite::Connection>>> = LazyLock::new(|| Mutex::new(open_db()));

fn lock_recover<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn db_path() -> Option<PathBuf> {
    let dir = crate::config::config_dir()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join("agent-port.db"))
}

fn open_db() -> Option<rusqlite::Connection> {
    let path = db_path()?;
    let conn = rusqlite::Connection::open(&path).ok()?;
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    conn.execute(
        "CREATE TABLE IF NOT EXISTS device_tokens (
            token TEXT PRIMARY KEY,
            created_at TEXT NOT NULL
        )",
        [],
    )
    .ok()?;
    Some(conn)
}

/// Load persisted device tokens into memory at startup.
pub(crate) fn load_device_tokens() {
    let tokens: Vec<String> = {
        let guard = lock_recover(&DB);
        let Some(conn) = guard.as_ref() else {
            return;
        };
        let Ok(mut stmt) = conn.prepare("SELECT token FROM device_tokens") else {
            return;
        };
        let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
            return;
        };
        rows.flatten().collect()
    };
    let mut set = lock_recover(&DEVICE_TOKENS);
    for token in tokens {
        set.insert(token);
    }
}

fn save_device_token(token: &str) {
    let guard = lock_recover(&DB);
    if let Some(conn) = guard.as_ref() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO device_tokens (token, created_at) VALUES (?1, ?2)",
            rusqlite::params![token, now_iso()],
        );
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushRegisterRequest {
    device_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushTestRequest {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    body: Option<String>,
    /// An https link the phone opens when the push is tapped.
    #[serde(default)]
    url: Option<String>,
}

/// The `openURL` key for a tapped push; only https links.
fn open_url_extra(url: Option<&str>) -> Option<(&'static str, &str)> {
    url.filter(|u| u.starts_with("https://"))
        .map(|u| ("openURL", u))
}

struct ApnsConfig {
    key_id: String,
    team_id: String,
    key_pem: String,
    bundle_id: String,
    production: bool,
}

fn apns_config() -> Option<ApnsConfig> {
    let key_id = env::var("APNS_KEY_ID").ok().filter(|s| !s.is_empty())?;
    let team_id = env::var("APNS_TEAM_ID").ok().filter(|s| !s.is_empty())?;
    let key_path = env::var("APNS_KEY_PATH").ok().filter(|s| !s.is_empty())?;
    let key_pem = fs::read_to_string(&key_path).ok()?;
    let bundle_id = env::var("APNS_BUNDLE_ID")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "com.xiaoxiunique.shizhen.ios".to_string());
    let production = env::var("APNS_ENV")
        .map(|v| {
            let v = v.to_ascii_lowercase();
            v == "production" || v == "prod"
        })
        .unwrap_or(false);
    Some(ApnsConfig {
        key_id,
        team_id,
        key_pem,
        bundle_id,
        production,
    })
}

fn apns_jwt(cfg: &ApnsConfig) -> Option<String> {
    if let Some((token, at)) = lock_recover(&APNS_JWT).as_ref() {
        if at.elapsed() < Duration::from_secs(50 * 60) {
            return Some(token.clone());
        }
    }
    #[derive(serde::Serialize)]
    struct Claims {
        iss: String,
        iat: i64,
    }
    let key = jsonwebtoken::EncodingKey::from_ec_pem(cfg.key_pem.as_bytes()).ok()?;
    let mut header = jsonwebtoken::Header::new(jsonwebtoken::Algorithm::ES256);
    header.kid = Some(cfg.key_id.clone());
    let claims = Claims {
        iss: cfg.team_id.clone(),
        iat: chrono::Utc::now().timestamp(),
    };
    let token = jsonwebtoken::encode(&header, &claims, &key).ok()?;
    *lock_recover(&APNS_JWT) = Some((token.clone(), Instant::now()));
    Some(token)
}

fn alert_payload(title: &str, body: &str, extra: Option<(&str, &str)>) -> serde_json::Value {
    let mut payload = json!({
        "aps": {
            "alert": { "title": title, "body": body },
            "sound": "default",
        }
    });
    if let Some((key, value)) = extra {
        payload[key] = json!(value);
    }
    payload
}

pub(crate) fn notify_creation(title: &str, body: &str, project: &str) {
    notify_all(title, body, "creationProject", project, "creation push");
}

pub(crate) fn notify_sms(title: &str, body: &str, request: &str) {
    notify_all(title, body, "smsRequest", request, "sms push");
}

fn notify_all(title: &str, body: &str, key: &'static str, value: &str, what: &'static str) {
    let Some(cfg) = apns_config() else {
        return;
    };
    let (title, body, value) = (title.to_string(), body.to_string(), value.to_string());
    tokio::task::spawn_blocking(move || {
        let tokens: Vec<String> = lock_recover(&DEVICE_TOKENS).iter().cloned().collect();
        if tokens.is_empty() {
            return;
        }
        let Some(jwt) = apns_jwt(&cfg) else {
            return;
        };
        let payload = alert_payload(&title, &body, Some((key, &value)));
        for token in tokens {
            if let Err(e) = apns_post(&cfg, &jwt, &token, &payload) {
                eprintln!("{what}: {e}");
            }
        }
    });
}

fn apns_host(production: bool) -> &'static str {
    if production {
        "api.push.apple.com"
    } else {
        "api.sandbox.push.apple.com"
    }
}

/// Send to `token` on the environment it is known to live on; a
/// `BadDeviceToken` means the token is from the other one, so try that and
/// remember which worked.
fn on_its_environment(
    cfg: &ApnsConfig,
    token: &str,
    send: impl Fn(&'static str) -> Result<(), String>,
) -> Result<(), String> {
    let other = lock_recover(&OTHER_ENV_TOKENS).contains(token);
    match send(apns_host(cfg.production != other)) {
        Err(e) if e.contains("BadDeviceToken") => {
            send(apns_host(cfg.production == other))?;
            let mut set = lock_recover(&OTHER_ENV_TOKENS);
            if other {
                set.remove(token);
            } else {
                set.insert(token.to_string());
            }
            Ok(())
        }
        result => result,
    }
}

fn apns_post(
    cfg: &ApnsConfig,
    jwt: &str,
    device_token: &str,
    payload: &serde_json::Value,
) -> Result<(), String> {
    on_its_environment(cfg, device_token, |host| {
        apns_post_to(host, cfg, jwt, device_token, payload)
    })
}

fn apns_post_to(
    host: &str,
    cfg: &ApnsConfig,
    jwt: &str,
    device_token: &str,
    payload: &serde_json::Value,
) -> Result<(), String> {
    let url = format!("https://{host}/3/device/{device_token}");
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(&url)
        .header("authorization", format!("bearer {jwt}"))
        .header("apns-topic", cfg.bundle_id.as_str())
        .header("apns-push-type", "alert")
        .header("apns-priority", "10")
        .json(payload)
        .send()
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(format!("{status}: {}", resp.text().unwrap_or_default()))
    }
}

pub(crate) async fn api_push_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return json_response(StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    }
    let cfg = apns_config();
    let env = match &cfg {
        Some(c) if c.production => "production",
        Some(_) => "sandbox",
        None => "unset",
    };
    let count = lock_recover(&DEVICE_TOKENS).len();
    json_response(
        StatusCode::OK,
        json!({
            "ok": true,
            "configured": cfg.is_some(),
            "env": env,
            "deviceCount": count,
            "liveActivityCount": 0,
        }),
    )
}

pub(crate) async fn api_push_register(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    Json(body): Json<PushRegisterRequest>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return json_response(StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    }
    let token = body.device_token.trim().to_string();
    if token.is_empty() {
        return json_response(
            StatusCode::BAD_REQUEST,
            json!({ "error": "deviceToken is required" }),
        );
    }
    lock_recover(&DEVICE_TOKENS).insert(token.clone());
    save_device_token(&token);
    let count = lock_recover(&DEVICE_TOKENS).len();
    json_response(StatusCode::OK, json!({ "ok": true, "count": count }))
}

pub(crate) async fn api_push_test(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    Json(body): Json<PushTestRequest>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return json_response(StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    }
    let Some(cfg) = apns_config() else {
        return json_response(
            StatusCode::OK,
            json!({ "ok": false, "error": "APNs not configured (set APNS_KEY_ID / APNS_TEAM_ID / APNS_KEY_PATH)" }),
        );
    };
    let title = body.title.unwrap_or_else(|| "拾帧".to_string());
    let text = body.body.unwrap_or_else(|| "测试推送 ✅".to_string());
    let url = body.url;
    let results = tokio::task::spawn_blocking(move || {
        let tokens: Vec<String> = lock_recover(&DEVICE_TOKENS).iter().cloned().collect();
        if tokens.is_empty() {
            return json!({ "ok": false, "error": "no registered devices" });
        }
        let Some(jwt) = apns_jwt(&cfg) else {
            return json!({ "ok": false, "error": "failed to mint APNs JWT" });
        };
        let env = if cfg.production {
            "production"
        } else {
            "sandbox"
        };
        let per: Vec<serde_json::Value> = tokens
            .iter()
            .map(|t| {
                let head: String = t.chars().take(12).collect();
                let payload = alert_payload(&title, &text, open_url_extra(url.as_deref()));
                match apns_post(&cfg, &jwt, t, &payload) {
                    Ok(()) => json!({ "token": format!("{head}…"), "ok": true }),
                    Err(e) => json!({ "token": format!("{head}…"), "ok": false, "error": e }),
                }
            })
            .collect();
        json!({ "ok": true, "env": env, "results": per })
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "error": format!("join error: {e}") }));
    json_response(StatusCode::OK, results)
}

#[cfg(test)]
mod creation_push_tests {
    use super::*;

    #[test]
    fn test_push_opens_only_https_links() {
        assert_eq!(
            open_url_extra(Some("https://mp.weixin.qq.com/mpapp/")),
            Some(("openURL", "https://mp.weixin.qq.com/mpapp/"))
        );
        assert_eq!(open_url_extra(Some("weixin://x")), None);
        assert_eq!(open_url_extra(Some("")), None);
        assert_eq!(open_url_extra(None), None);
    }

    #[test]
    fn alert_payload_carries_extra_key() {
        let p = alert_payload("搬小书", "第 2 版好了", Some(("creationProject", "x")));
        assert_eq!(p["aps"]["alert"]["title"], "搬小书");
        assert_eq!(p["aps"]["alert"]["body"], "第 2 版好了");
        assert_eq!(p["aps"]["sound"], "default");
        assert_eq!(p["creationProject"], "x");
        let plain = alert_payload("t", "b", None);
        assert!(plain.get("creationProject").is_none() && plain.get("paneId").is_none());
        assert_eq!(
            alert_payload("t", "b", Some(("paneId", "%1")))["paneId"],
            "%1"
        );
    }

    #[test]
    fn a_sandbox_token_is_sent_to_sandbox_and_remembered() {
        let cfg = ApnsConfig {
            key_id: String::new(),
            team_id: String::new(),
            key_pem: String::new(),
            bundle_id: String::new(),
            production: true,
        };
        let hosts = Mutex::new(Vec::new());
        let sandbox_only = |host: &'static str| {
            hosts.lock().unwrap().push(host);
            if host == "api.sandbox.push.apple.com" {
                Ok(())
            } else {
                Err("400 Bad Request: {\"reason\":\"BadDeviceToken\"}".to_string())
            }
        };
        assert!(on_its_environment(&cfg, "dev-token", &sandbox_only).is_ok());
        assert!(on_its_environment(&cfg, "dev-token", &sandbox_only).is_ok());
        assert_eq!(
            *hosts.lock().unwrap(),
            [
                "api.push.apple.com",
                "api.sandbox.push.apple.com",
                "api.sandbox.push.apple.com"
            ]
        );
        let refused = |_: &'static str| Err("403 Forbidden".to_string());
        assert!(on_its_environment(&cfg, "prod-token", refused).is_err());
        assert!(!lock_recover(&OTHER_ENV_TOKENS).contains("prod-token"));
    }
}
