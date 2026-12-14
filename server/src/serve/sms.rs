//! SMS code relay. A tool on the Mac (薯薯桌面版 logging in or posting) that
//! needs a code sent by SMS files a request here; every phone gets a push.
//! Tapping it shows which number the code is about to go, or went, to; the
//! user types the code on the phone and the tool, long-polling, gets it.
//! Memory only: a request lives 15 minutes.

use crate::serve::server::{is_authed, json_response, AppState};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, Response, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

const LIFETIME_SECS: i64 = 15 * 60;
const MAX_WAIT_SECS: u64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SmsStatus {
    /// The tool is about to send the code.
    Pending,
    /// The code went out; waiting for the user to type it.
    Sent,
    Answered,
    Cancelled,
    Expired,
}

impl SmsStatus {
    fn open(self) -> bool {
        matches!(self, SmsStatus::Pending | SmsStatus::Sent)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmsRequest {
    pub id: String,
    /// Who asks, e.g. 薯薯桌面版.
    pub source: String,
    /// Platform and account, e.g. 小蜜蜂 · 138****0000.
    pub title: String,
    /// What the code is for, e.g. 登录 / 发布验证.
    pub purpose: String,
    /// The number as the tool knows it (may be masked).
    pub phone: String,
    pub status: SmsStatus,
    pub code: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Default, Deserialize)]
pub struct NewRequest {
    #[serde(default)]
    pub source: String,
    pub title: String,
    #[serde(default)]
    pub purpose: String,
    #[serde(default)]
    pub phone: String,
    /// The code already went out.
    #[serde(default)]
    pub sent: bool,
}

/// The requests, newest first; pure so tests can drive it with their own clock.
#[derive(Default)]
pub struct SmsStore {
    requests: Vec<SmsRequest>,
}

static SEQ: AtomicU64 = AtomicU64::new(0);

fn new_id(now: i64) -> String {
    format!(
        "{now:x}{:04x}",
        SEQ.fetch_add(1, Ordering::Relaxed) & 0xffff
    )
}

impl SmsStore {
    pub fn create(&mut self, req: NewRequest, now: i64) -> Result<SmsRequest, String> {
        if req.title.trim().is_empty() {
            return Err("要写明是哪个账号要验证码（title）".into());
        }
        self.expire(now);
        let request = SmsRequest {
            id: new_id(now),
            source: if req.source.trim().is_empty() {
                "Mac".into()
            } else {
                req.source.trim().into()
            },
            title: req.title.trim().into(),
            purpose: req.purpose.trim().into(),
            phone: req.phone.trim().into(),
            status: if req.sent {
                SmsStatus::Sent
            } else {
                SmsStatus::Pending
            },
            code: None,
            created_at: now,
            updated_at: now,
        };
        self.requests.insert(0, request.clone());
        Ok(request)
    }

    pub fn get(&mut self, id: &str, now: i64) -> Option<SmsRequest> {
        self.expire(now);
        self.requests.iter().find(|r| r.id == id).cloned()
    }

    /// Open ones and the ones answered in the last minutes, newest first.
    pub fn list(&mut self, now: i64) -> Vec<SmsRequest> {
        self.expire(now);
        self.requests.clone()
    }

    fn change(
        &mut self,
        id: &str,
        now: i64,
        apply: impl FnOnce(&mut SmsRequest) -> Result<(), String>,
    ) -> Result<SmsRequest, String> {
        self.expire(now);
        let r = self
            .requests
            .iter_mut()
            .find(|r| r.id == id)
            .ok_or("没有这一单（过期了？）")?;
        apply(r)?;
        r.updated_at = now;
        Ok(r.clone())
    }

    pub fn mark_sent(
        &mut self,
        id: &str,
        phone: Option<String>,
        now: i64,
    ) -> Result<SmsRequest, String> {
        self.change(id, now, |r| {
            if !r.status.open() {
                return Err("这一单已经结束了".into());
            }
            r.status = SmsStatus::Sent;
            if let Some(p) = phone.filter(|p| !p.trim().is_empty()) {
                r.phone = p.trim().into();
            }
            Ok(())
        })
    }

    pub fn answer(&mut self, id: &str, code: &str, now: i64) -> Result<SmsRequest, String> {
        let code = code.trim().to_string();
        if code.is_empty() {
            return Err("验证码是空的".into());
        }
        self.change(id, now, |r| {
            if !r.status.open() {
                return Err("这一单已经结束了".into());
            }
            r.status = SmsStatus::Answered;
            r.code = Some(code);
            Ok(())
        })
    }

    pub fn cancel(&mut self, id: &str, now: i64) -> Result<SmsRequest, String> {
        self.change(id, now, |r| {
            if r.status.open() {
                r.status = SmsStatus::Cancelled;
            }
            Ok(())
        })
    }

    /// Open requests past their lifetime turn expired; finished ones are
    /// dropped after the same time.
    fn expire(&mut self, now: i64) {
        for r in &mut self.requests {
            if r.status.open() && now - r.created_at > LIFETIME_SECS {
                r.status = SmsStatus::Expired;
                r.updated_at = now;
            }
        }
        self.requests
            .retain(|r| r.status.open() || now - r.updated_at <= LIFETIME_SECS);
    }
}

static STORE: LazyLock<Mutex<SmsStore>> = LazyLock::new(|| Mutex::new(SmsStore::default()));
/// Woken on every change, for the long polls.
static CHANGED: LazyLock<Notify> = LazyLock::new(Notify::new);

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn store() -> std::sync::MutexGuard<'static, SmsStore> {
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

fn error(status: StatusCode, message: &str) -> Response<Body> {
    json_response(status, json!({ "error": message }))
}

fn reply(result: Result<SmsRequest, String>) -> Response<Body> {
    match result {
        Ok(r) => {
            CHANGED.notify_waiters();
            json_response(StatusCode::OK, json!({ "request": r }))
        }
        Err(e) => error(StatusCode::BAD_REQUEST, &e),
    }
}

fn push_for(r: &SmsRequest) {
    let what = if r.purpose.is_empty() {
        "短信验证码".to_string()
    } else {
        format!("{}的短信验证码", r.purpose)
    };
    let body = match (r.status, r.phone.is_empty()) {
        (SmsStatus::Sent, false) => format!("已发到 {}，点开填验证码", r.phone),
        (SmsStatus::Sent, true) => "验证码已发出，点开填验证码".to_string(),
        (_, false) => format!("马上要给 {} 发验证码", r.phone),
        _ => "马上要发验证码".to_string(),
    };
    crate::serve::full::push::notify_sms(&format!("{} · {what}", r.title), &body, &r.id);
}

type Q = Query<HashMap<String, String>>;

/// `POST /api/sms/requests`: file a request; every phone gets a push.
pub(crate) async fn api_create(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
    Json(body): Json<NewRequest>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let result = store().create(body, now());
    if let Ok(r) = &result {
        push_for(r);
    }
    reply(result)
}

/// `GET /api/sms/requests`: what the phone shows.
pub(crate) async fn api_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    json_response(StatusCode::OK, json!({ "requests": store().list(now()) }))
}

/// `GET /api/sms/requests/{id}?wait=<seconds>`: with `wait`, holds until the
/// request is no longer open (or the wait runs out).
pub(crate) async fn api_get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
    Path(id): Path<String>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let wait = query
        .get("wait")
        .and_then(|w| w.parse::<u64>().ok())
        .unwrap_or(0)
        .min(MAX_WAIT_SECS);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
    loop {
        // Registered before looking, so a change in between still wakes us.
        let changed = CHANGED.notified();
        let Some(r) = store().get(&id, now()) else {
            return error(StatusCode::NOT_FOUND, "没有这一单（过期了？）");
        };
        if !r.status.open() || tokio::time::Instant::now() >= deadline {
            return json_response(StatusCode::OK, json!({ "request": r }));
        }
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        // Wake at least every few seconds so expiry is noticed.
        let _ = tokio::time::timeout(left.min(Duration::from_secs(5)), changed).await;
    }
}

#[derive(Deserialize, Default)]
pub(crate) struct SentBody {
    #[serde(default)]
    phone: Option<String>,
}

/// `POST /api/sms/requests/{id}/sent`: the code went out (to `phone`).
pub(crate) async fn api_sent(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
    Path(id): Path<String>,
    body: Option<Json<SentBody>>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let phone = body.and_then(|Json(b)| b.phone);
    let result = store().mark_sent(&id, phone, now());
    if let Ok(r) = &result {
        push_for(r);
    }
    reply(result)
}

#[derive(Deserialize)]
pub(crate) struct CodeBody {
    code: String,
}

/// `POST /api/sms/requests/{id}/code`: the user typed the code on the phone.
pub(crate) async fn api_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
    Path(id): Path<String>,
    Json(body): Json<CodeBody>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    reply(store().answer(&id, &body.code, now()))
}

/// `POST /api/sms/requests/{id}/cancel`
pub(crate) async fn api_cancel(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Q,
    Path(id): Path<String>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    reply(store().cancel(&id, now()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(title: &str, sent: bool) -> NewRequest {
        NewRequest {
            source: "薯薯".into(),
            title: title.into(),
            purpose: "登录".into(),
            phone: "138****0000".into(),
            sent,
        }
    }

    #[test]
    fn a_request_goes_pending_then_sent_then_answered() {
        let mut s = SmsStore::default();
        let r = s.create(new("小蜜蜂 · 138****0000", false), 100).unwrap();
        assert_eq!(r.status, SmsStatus::Pending);
        let r = s.mark_sent(&r.id, Some("13800000000".into()), 110).unwrap();
        assert_eq!(
            (r.status, r.phone.as_str()),
            (SmsStatus::Sent, "13800000000")
        );
        let r = s.answer(&r.id, " 123456 ", 120).unwrap();
        assert_eq!(
            (r.status, r.code.as_deref()),
            (SmsStatus::Answered, Some("123456"))
        );
        assert!(s.answer(&r.id, "654321", 130).is_err(), "answered once");
    }

    #[test]
    fn an_empty_code_or_title_is_refused() {
        let mut s = SmsStore::default();
        assert!(s.create(new(" ", true), 0).is_err());
        let r = s.create(new("抖音 · 全占说", true), 0).unwrap();
        assert!(s.answer(&r.id, "  ", 1).is_err());
    }

    #[test]
    fn open_requests_expire_and_finished_ones_are_dropped_later() {
        let mut s = SmsStore::default();
        let open = s.create(new("a", true), 0).unwrap();
        let done = s.create(new("b", true), 0).unwrap();
        s.answer(&done.id, "1", 10).unwrap();
        assert_eq!(
            s.get(&open.id, LIFETIME_SECS + 1).unwrap().status,
            SmsStatus::Expired
        );
        assert!(s.answer(&open.id, "1", LIFETIME_SECS + 2).is_err());
        assert!(s.get(&done.id, 10 + LIFETIME_SECS + 1).is_none());
    }

    #[test]
    fn cancelling_closes_an_open_request_only() {
        let mut s = SmsStore::default();
        let r = s.create(new("a", false), 0).unwrap();
        assert_eq!(s.cancel(&r.id, 1).unwrap().status, SmsStatus::Cancelled);
        let r = s.create(new("b", true), 2).unwrap();
        s.answer(&r.id, "9", 3).unwrap();
        assert_eq!(s.cancel(&r.id, 4).unwrap().status, SmsStatus::Answered);
    }
}
