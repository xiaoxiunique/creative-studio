//! `/api/creation/*`: the phone's creation-mode API (see the contract in
//! `docs/superpowers/plans/2026-10-28-creation-backend.md`).

use super::index::{self, ProjectRef};
use super::model::{Quote, RunKind};
use super::runner::{CreationError, RunManager};
use super::spec;
use crate::serve::server::{is_authed, json_response, AppState};
use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Component;

type Mgr = Option<RunManager>;
type Q = Query<HashMap<String, String>>;

#[cfg(test)]
pub fn router_with(mgr: Mgr) -> Router<AppState> {
    router().layer(Extension(mgr)).layer(Extension(None::<crate::serve::ops::Ops>))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/creation/projects", get(list).post(create))
        .route("/api/creation/models", get(models))
        .route("/api/creation/styles", get(styles))
        .route("/api/creation/voices", get(voices))
        .route("/api/creation/projects/{name}", get(detail).delete(remove))
        .route(
            "/api/creation/projects/{name}/messages",
            get(messages).post(send),
        )
        .route("/api/creation/projects/{name}/stop", post(stop))
        .route("/api/creation/projects/{name}/runs/{id}/retry", post(retry))
        .route("/api/creation/projects/{name}/tags", post(set_tags))
        .route(
            "/api/creation/projects/{name}/versions/{v}/final",
            post(set_final),
        )
        .route("/api/creation/publish/accounts", get(publish_accounts))
        .route("/api/creation/accounts/login", post(login_account))
        .route("/api/creation/shushu/{tool}", post(shushu_tool))
        .route(
            "/api/creation/projects/{name}/versions/{v}/publications",
            post(start_publication),
        )
        .route(
            "/api/creation/projects/{name}/publications/{id}/{action}",
            post(publication_action),
        )
        .route("/api/creation/media/{name}/{*path}", get(media))
        .route("/api/creation/uploads", post(upload))
        .route("/api/creation/uploads/{file}", get(uploaded))
        .route("/api/creation/ws", get(ws))
}

fn err(status: StatusCode, msg: &str) -> Response<Body> {
    json_response(status, json!({ "error": msg }))
}

/// Auth first, then whether creation is set up at all.
fn guard(
    state: &AppState,
    headers: &HeaderMap,
    query: &Q,
    mgr: &Mgr,
) -> Result<RunManager, Response<Body>> {
    if !is_authed(state, headers, query) {
        return Err(err(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    mgr.clone()
        .ok_or_else(|| err(StatusCode::SERVICE_UNAVAILABLE, "请先在 Mac 上完成设置"))
}

fn creation_error(e: CreationError) -> Response<Body> {
    match e {
        CreationError::NotFound => err(StatusCode::NOT_FOUND, "没有这个项目"),
        CreationError::Busy => err(StatusCode::CONFLICT, "正在制作中，等这一轮做完"),
        CreationError::NotRetryable => err(StatusCode::CONFLICT, "这一轮不能重试"),
        CreationError::Io(m) => err(StatusCode::INTERNAL_SERVER_ERROR, &m),
        CreationError::Publishing => err(StatusCode::CONFLICT, "正在发布到小红书，发完再说"),
        CreationError::Invalid(m) => err(StatusCode::BAD_REQUEST, &m),
        CreationError::Shushu(m) => err(StatusCode::BAD_GATEWAY, &m),
        CreationError::NoShushu => err(
            StatusCode::SERVICE_UNAVAILABLE,
            crate::serve::creation::shushu::MCP_SETUP,
        ),
    }
}

/// A manifest's local `YYYY-MM-DD HH:MM:SS` as UTC RFC3339.
pub(crate) fn local_to_rfc3339(s: &str) -> Option<String> {
    use chrono::TimeZone;
    let naive = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").ok()?;
    let local = chrono::Local.from_local_datetime(&naive).earliest()?;
    Some(
        local
            .with_timezone(&chrono::Utc)
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

fn summary(mgr: &RunManager, p: &ProjectRef) -> Value {
    let vs = index::versions(&p.dir);
    let latest = vs.last();
    let rec = mgr.record(&p.name);
    let last_run = rec.runs.last();
    let mut times: Vec<chrono::DateTime<chrono::FixedOffset>> = Vec::new();
    for t in [
        last_run.and_then(|r| r.ended_at.clone()),
        last_run.map(|r| r.started_at.clone()),
        latest.and_then(|v| local_to_rfc3339(&v.created)),
    ]
    .into_iter()
    .flatten()
    {
        if let Ok(d) = chrono::DateTime::parse_from_rfc3339(&t) {
            times.push(d);
        }
    }
    let updated = times
        .into_iter()
        .max()
        .map(|d| {
            d.with_timezone(&chrono::Utc)
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        })
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".into());
    json!({
        "name": p.name,
        "model": rec.model.clone().unwrap_or_default(),
        "tier": p.tier,
        "title": index::title(&p.dir),
        "kind": index::kind(latest),
        "versions": vs.len(),
        "latest": latest.map(|v| json!({
            "version": v.version,
            "created": v.created,
            "duration": v.duration,
            "cover": index::cover(v),
            "output": v.outputs.first(),
        })),
        "finalVersion": rec.final_version,
        "run": rec.runs.iter().rev().find(|r| r.status.is_active()).map(|r| r.api_json()),
        "lastMessage": rec.runs.iter().rev().find(|r| r.system_notice().is_none()).map(|r| &r.text),
        "published": published_platforms(&rec.publications),
        "tags": rec.tags,
        "updatedAt": updated,
    })
}

/// The platforms a project has gone out on, each once, in the order it first
/// did — the list marks which videos are already posted.
fn published_platforms(publications: &[crate::serve::creation::model::Publication]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in publications {
        if p.status == crate::serve::creation::model::PubStatus::Published
            && !out.contains(&p.platform)
        {
            out.push(p.platform.clone());
        }
    }
    out
}

fn summaries(mgr: &RunManager) -> Vec<Value> {
    let mut all: Vec<Value> = index::list_projects(mgr.root())
        .iter()
        .map(|p| summary(mgr, p))
        .collect();
    all.sort_by(|a, b| {
        let active = |v: &Value| !v["run"].is_null();
        active(b)
            .cmp(&active(a))
            .then_with(|| b["updatedAt"].as_str().cmp(&a["updatedAt"].as_str()))
    });
    all
}

pub(crate) fn hello_frame(projects: Vec<Value>) -> Value {
    json!({ "type": "hello", "projects": projects })
}

async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    json_response(StatusCode::OK, json!({ "projects": summaries(&mgr) }))
}

fn find(mgr: &RunManager, name: &str) -> Result<ProjectRef, Response<Body>> {
    index::find_project(mgr.root(), name).ok_or_else(|| creation_error(CreationError::NotFound))
}

async fn detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Extension(ops): Extension<Option<crate::serve::ops::Ops>>,
    Path(name): Path<String>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let p = match find(&mgr, &name) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let final_version = mgr.record(&name).final_version;
    let mut versions = index::versions(&p.dir);
    for v in &mut versions {
        v.r#final = final_version.as_deref() == Some(v.version.as_str());
    }
    versions.reverse();
    let mut body = summary(&mgr, &p);
    body["brief"] = json!(std::fs::read_to_string(p.dir.join("brief.md")).unwrap_or_default());
    body["versionList"] = json!(versions);
    let mut publications = mgr.record(&name).publications;
    publications.reverse();
    body["publications"] = publications.iter().map(|p| p.api_json()).collect();
    // A day of a 运营 plan: the chat offers to confirm it.
    body["opsDay"] = ops
        .and_then(|o| o.item_for_project(&name))
        .unwrap_or(Value::Null);
    json_response(StatusCode::OK, body)
}

async fn remove(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let p = match find(&mgr, &name) {
        Ok(p) => p,
        Err(r) => return r,
    };
    if mgr.active_run(&name).is_some() {
        return creation_error(CreationError::Busy);
    }
    let Some(home) = dirs::home_dir() else {
        return err(StatusCode::INTERNAL_SERVER_ERROR, "找不到废纸篓");
    };
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H-%M-%S");
    if let Err(e) = std::fs::rename(&p.dir, home.join(".Trash").join(format!("{name} {stamp}"))) {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("移到废纸篓失败：{e}"),
        );
    }
    match mgr.forget(&name) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => creation_error(e),
    }
}

async fn messages(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if let Err(r) = find(&mgr, &name) {
        return r;
    }
    let runs: Vec<Value> = mgr
        .record(&name)
        .runs
        .iter()
        .map(|r| r.api_json())
        .collect();
    json_response(StatusCode::OK, json!({ "runs": runs }))
}

/// Swap each inline frame grab for a file in the uploads dir.
fn store_images(mgr: &RunManager, quotes: &mut [Quote]) -> Result<(), String> {
    for q in quotes.iter_mut() {
        let Some(data) = q.image.take() else { continue };
        let (ext, b64) = ["png", "jpeg", "webp"]
            .iter()
            .find_map(|e| {
                data.strip_prefix(&format!("data:image/{e};base64,"))
                    .map(|b| (if *e == "jpeg" { "jpg" } else { e }, b))
            })
            .ok_or("截图格式不对")?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| "截图格式不对")?;
        // Non-interactive Claude/Codex can read the library, but cannot
        // ask for access to the server's config folder. Keep new grabs
        // beside other user-supplied media, with the legacy path unchanged.
        let cfg = &mgr.inner.cfg;
        let in_library = cfg.agent.is_some()
            || cfg.models.iter().any(|m| super::agent::Agent::from_id(m).is_some());
        let dir = if in_library {
            mgr.root().join(".cr/uploads")
        } else {
            mgr.store().uploads_dir()
        };
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        if in_library {
            let real = dir.canonicalize().map_err(|e| e.to_string())?;
            if !real.starts_with(mgr.root().canonicalize().map_err(|e| e.to_string())?) {
                return Err("作品库素材目录越界".into());
            }
        }
        let file = dir.join(format!(
            "{}-{}.{ext}",
            chrono::Utc::now().timestamp_millis(),
            q.at.map(|a| (a * 1000.0) as u64).unwrap_or(0)
        ));
        std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
        q.image_path = Some(file.display().to_string());
    }
    Ok(())
}

#[derive(Deserialize)]
struct SendBody {
    #[serde(default)]
    text: String,
    #[serde(default)]
    quotes: Vec<Quote>,
}

async fn send(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
    Json(mut body): Json<SendBody>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let text = body.text.trim().to_string();
    if text.is_empty() && body.quotes.is_empty() {
        return err(StatusCode::BAD_REQUEST, "消息是空的");
    }
    if let Err(e) = store_images(&mgr, &mut body.quotes) {
        return err(StatusCode::BAD_REQUEST, &e);
    }
    match mgr
        .submit(&name, RunKind::Feedback, text, body.quotes)
        .await
    {
        Ok(r) => json_response(
            StatusCode::OK,
            json!({ "runId": r.run_id, "interrupted": r.interrupted }),
        ),
        Err(e) => creation_error(e),
    }
}

/// A fresh `projects/demo/<slug>`: `create_dir` fails if another request
/// got there first, so two creates in one minute never share a folder. New
/// projects are tries, not templates; the repo promotes them by hand.
fn claim_project_dir(root: &std::path::Path) -> std::io::Result<(String, std::path::PathBuf)> {
    let parent = root.join("projects").join("demo");
    std::fs::create_dir_all(&parent)?;
    let mut taken: Vec<String> = index::list_projects(root)
        .into_iter()
        .map(|p| p.name)
        .collect();
    loop {
        let name = index::new_slug(chrono::Local::now(), &taken);
        let dir = parent.join(&name);
        match std::fs::create_dir(&dir) {
            Ok(()) => return Ok((name, dir)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => taken.push(name),
            Err(e) => return Err(e),
        }
    }
}

#[derive(Deserialize)]
struct CreateBody {
    #[serde(default)]
    request: String,
    #[serde(default)]
    quotes: Vec<Quote>,
    /// Style, ratio and voice picked on the phone; older apps send none.
    #[serde(default)]
    spec: Option<spec::Spec>,
    /// One of `GET /api/creation/models`; empty or absent: the default.
    #[serde(default)]
    model: String,
}

/// `GET /api/creation/models`: what a new project may be made on.
async fn models(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let list: Vec<Value> = mgr
        .models()
        .into_iter()
        .map(|(id, label)| json!({ "id": id, "label": label }))
        .collect();
    json_response(StatusCode::OK, json!({ "models": list }))
}

async fn styles(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    json_response(
        StatusCode::OK,
        json!({ "styles": spec::styles(mgr.root()) }),
    )
}

async fn voices(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    json_response(
        StatusCode::OK,
        json!({ "voices": spec::voices(mgr.root()) }),
    )
}

async fn create(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Json(mut body): Json<CreateBody>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let request = body.request.trim().to_string();
    if request.is_empty() {
        return err(StatusCode::BAD_REQUEST, "想做什么还没写");
    }
    let section = match body
        .spec
        .as_ref()
        .map(|s| spec::section(mgr.root(), s))
        .transpose()
    {
        Ok(s) => s,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    if !mgr.models().iter().any(|(id, _)| *id == body.model) {
        return err(
            StatusCode::BAD_REQUEST,
            &format!("没有这个模型：{}", body.model),
        );
    }
    if let Err(e) = store_images(&mgr, &mut body.quotes) {
        return err(StatusCode::BAD_REQUEST, &e);
    }
    let (name, dir) = match claim_project_dir(mgr.root()) {
        Ok(v) => v,
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("建项目失败：{e}"),
            )
        }
    };
    if let Err(e) = index::write_brief(&dir, &request, section.as_deref()) {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("建项目失败：{e}"),
        );
    }
    if let Err(e) = mgr.set_model(&name, &body.model) {
        return creation_error(e);
    }
    match mgr
        .submit(&name, RunKind::Create, request, body.quotes)
        .await
    {
        Ok(r) => json_response(StatusCode::OK, json!({ "name": name, "runId": r.run_id })),
        Err(e) => creation_error(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StopBody {
    run_id: Option<String>,
}

async fn stop(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
    body: Option<Json<StopBody>>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if let Err(e) = mgr.project(&name) {
        return creation_error(e);
    }
    let expected = body.and_then(|Json(b)| b.run_id);
    if !mgr.stop_run(&name, expected.as_deref()) {
        return err(StatusCode::CONFLICT, "这一轮已结束或正在停止");
    }
    json_response(StatusCode::OK, json!({"ok": true}))
}

async fn retry(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path((name, id)): Path<(String, String)>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    match mgr.retry(&name, &id).await {
        Ok(run_id) => json_response(StatusCode::OK, json!({ "runId": run_id })),
        Err(e) => creation_error(e),
    }
}

async fn set_final(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path((name, v)): Path<(String, String)>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    match mgr.set_final(&name, &v) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => creation_error(e),
    }
}

#[derive(Deserialize)]
struct TagsBody {
    tags: Vec<String>,
}

/// `POST …/tags`: `{"tags": […]}` replaces the project's tags.
async fn set_tags(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
    Json(body): Json<TagsBody>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    match mgr.set_tags(&name, &body.tags) {
        Ok(()) => json_response(StatusCode::OK, json!({ "tags": mgr.record(&name).tags })),
        Err(e) => creation_error(e),
    }
}

/// The Xiaohongshu, 视频号, 抖音, 哔哩哔哩 and YouTube accounts on the Mac's shushu, to publish to.
async fn publish_accounts(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if mgr.is_demo() {
        let accounts: Vec<_> = crate::serve::ops::plans(mgr.root())
            .into_iter()
            .flat_map(|p| p.accounts())
            .map(|a| json!({
                "platform": a.platform, "accountId": a.account_id, "nickname": a.nickname,
                "status": "ok", "statusLabel": "演示账号", "selectable": true,
            }))
            .collect();
        return json_response(StatusCode::OK, json!({ "accounts": accounts }));
    }
    let shushu = match mgr.shushu() {
        Ok(s) => s,
        Err(e) => return creation_error(e),
    };
    match shushu.accounts().await {
        Ok(mut accounts) => {
            // The others are extra: without them, Xiaohongshu still works.
            for platform in [
                "channels", "douyin", "bilibili", "youtube", "kuaishou", "toutiao", "weibo",
            ] {
                if let Ok(more) = shushu.on(platform).accounts_on(platform).await {
                    accounts.extend(more);
                }
            }
            json_response(StatusCode::OK, json!({ "accounts": accounts }))
        }
        Err(e) => creation_error(CreationError::Shushu(e.message())),
    }
}

/// The shushu tools a phone page may call to look after logins: list and
/// check accounts (and read one's daily numbers), switch an account's auto
/// renew and the WeChat that renews it, and drive a login on the Mac (QR
/// code, WeChat quick login). Plus the 闲鱼助手 page's tools: auto-reply
/// switches, the listings on sale, forking a listing onto the user's own
/// account, and the broker's to-dos. Nothing else that posts, nothing that
/// deletes or hands out cookies.
const PHONE_SHUSHU_TOOLS: [&str; 20] = [
    "list_accounts",
    "get_account",
    "check_session",
    "set_auto_renew",
    "list_wechats",
    "set_login_wechat",
    "login_start",
    "login_status",
    "login_quick",
    "login_refresh",
    "login_cancel",
    // 闲鱼助手 (pocket page); delisting and order lists stay off the phone.
    "xianyu_assistant_status",
    "xianyu_items",
    "xianyu_set_auto_reply",
    "xianyu_fork_read",
    "xianyu_fork_rewrite",
    "xianyu_fork_publish",
    "xianyu_job",
    "xianyu_broker_overview",
    "xianyu_broker_action",
];

/// `POST /api/creation/shushu/{tool}`: one of `PHONE_SHUSHU_TOOLS` with the
/// body as its arguments, on the endpoint of the body's `platform` when given.
async fn shushu_tool(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(tool): Path<String>,
    body: Option<Json<Value>>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if !PHONE_SHUSHU_TOOLS.contains(&tool.as_str()) {
        return err(StatusCode::FORBIDDEN, "这个薯薯工具不开放给手机");
    }
    let shushu = match mgr.shushu() {
        Ok(s) => s,
        Err(e) => return creation_error(e),
    };
    let args = body.map(|Json(v)| v).unwrap_or_else(|| json!({}));
    let shushu = match args["platform"].as_str() {
        Some(p) => shushu.on(p),
        None => shushu,
    };
    match shushu.call(&tool, args).await {
        Ok(v) => json_response(StatusCode::OK, v),
        Err(e) => creation_error(CreationError::Shushu(e.message())),
    }
}

#[derive(Deserialize)]
struct LoginBody {
    platform: String,
    /// The cookies the phone's web view holds after logging in, as a
    /// browser extension exports them (`name`, `value`, `domain`, `path`, …).
    cookies: Vec<Value>,
}

/// A platform logged into on the phone: its cookies go to 薯薯, which
/// opens the platform with them, sees who is logged in and keeps them for
/// that account (the same account when it was logged out on the Mac).
async fn login_account(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Json(body): Json<LoginBody>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    if body.cookies.is_empty() {
        return err(StatusCode::BAD_REQUEST, "没有 Cookie：手机上还没登录上");
    }
    let shushu = match mgr.shushu() {
        Ok(s) => s,
        Err(e) => return creation_error(e),
    };
    let cookie = Value::Array(body.cookies).to_string();
    match shushu
        .call(
            "import_cookie",
            json!({"platform": body.platform, "cookie": cookie}),
        )
        .await
    {
        Ok(account) => json_response(StatusCode::OK, json!({ "account": account })),
        Err(e) => creation_error(CreationError::Shushu(e.message())),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartPublicationBody {
    account_id: String,
    #[serde(default)]
    nickname: String,
    /// What the user said to start it, shown as their message.
    #[serde(default)]
    request: String,
}

async fn start_publication(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path((name, v)): Path<(String, String)>,
    Json(body): Json<StartPublicationBody>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    publication_reply(
        mgr.start_draft(&name, &v, &body.account_id, &body.nickname, &body.request)
            .await,
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ConfirmBody {
    #[serde(default)]
    title: String,
    #[serde(default)]
    desc: String,
    /// 哔哩哔哩's and YouTube's tags as confirmed; absent: the draft's.
    #[serde(default)]
    tags: Option<Vec<String>>,
    /// `redraft`: how to change the last draft.
    #[serde(default)]
    instruction: Option<String>,
    /// `account`: the account to post to instead.
    #[serde(default)]
    account_id: String,
    #[serde(default)]
    nickname: String,
}

/// `redraft` (optionally with an instruction), `confirm` (with the title
/// and text the user settled on), `verify`, `notposted`, `stop` or `account`.
async fn publication_action(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path((name, id, action)): Path<(String, String, String)>,
    body: Option<Json<ConfirmBody>>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let body = body.map(|Json(b)| b).unwrap_or_default();
    publication_reply(match action.as_str() {
        "redraft" => mgr.redraft(&name, &id, body.instruction).await,
        "account" => {
            mgr.set_account(&name, &id, &body.account_id, &body.nickname)
                .await
        }
        "confirm" => {
            mgr.confirm_publish(&name, &id, body.title, body.desc, body.tags)
                .await
        }
        "verify" => mgr.verify_publication(&name, &id).await,
        "notposted" => mgr.mark_not_posted(&name, &id).await,
        "stop" => mgr.stop_publication(&name, &id).await,
        _ => Err(CreationError::NotFound),
    })
}

fn publication_reply(
    r: Result<crate::serve::creation::model::Publication, CreationError>,
) -> Response<Body> {
    match r {
        Ok(p) => json_response(StatusCode::OK, json!({ "publication": p.api_json() })),
        Err(e) => creation_error(e),
    }
}

/// Largest upload accepted: a few minutes of phone video.
const UPLOAD_MAX: u64 = 2 * 1024 * 1024 * 1024;

fn upload_extension(content_type: &str) -> Option<&'static str> {
    match content_type.split(';').next()?.trim() {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "video/quicktime" => Some("mov"),
        "video/mp4" => Some("mp4"),
        "video/x-m4v" => Some("m4v"),
        _ => None,
    }
}

/// `POST /api/creation/uploads`: a photo or video for the next message,
/// streamed to `<root>/.cr/uploads/` (where cr keeps its uploads too); the
/// reply's absolute path goes into the message text for bp to open.
async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    body: Body,
) -> Response<Body> {
    use tokio::io::AsyncWriteExt;
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let Some(ext) = upload_extension(content_type) else {
        return err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "只支持图片和视频");
    };
    let dir = mgr.root().join(".cr/uploads");
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("建目录失败：{e}"),
        );
    }
    let mut rnd = [0u8; 3];
    let _ = getrandom::getrandom(&mut rnd);
    let suffix: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!(
        "{}-{suffix}.{ext}",
        chrono::Utc::now().timestamp_millis()
    ));
    let mut file = match tokio::fs::File::create(&path).await {
        Ok(f) => f,
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("写文件失败：{e}"),
            )
        }
    };
    let mut size: u64 = 0;
    let mut stream = body.into_data_stream();
    let failure = loop {
        match stream.next().await {
            None => break None,
            Some(Err(_)) => break Some((StatusCode::BAD_REQUEST, "上传中断")),
            Some(Ok(chunk)) => {
                size += chunk.len() as u64;
                if size > UPLOAD_MAX {
                    break Some((StatusCode::PAYLOAD_TOO_LARGE, "文件太大"));
                }
                if file.write_all(&chunk).await.is_err() {
                    break Some((StatusCode::INTERNAL_SERVER_ERROR, "写文件失败"));
                }
            }
        }
    };
    let failure = failure.or(if size == 0 {
        Some((StatusCode::BAD_REQUEST, "文件是空的"))
    } else {
        None
    });
    let flushed = file.flush().await;
    if let Some((status, msg)) = failure.or(flushed
        .err()
        .map(|_| (StatusCode::INTERNAL_SERVER_ERROR, "写文件失败")))
    {
        let _ = tokio::fs::remove_file(&path).await;
        return err(status, msg);
    }
    json_response(
        StatusCode::OK,
        json!({
            "ok": true,
            "path": path.to_string_lossy(),
            "size": size,
            "contentType": content_type,
        }),
    )
}

async fn media(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path((name, path)): Path<(String, String)>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let p = match find(&mgr, &name) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let rel = std::path::Path::new(&path);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return err(StatusCode::BAD_REQUEST, "路径越界");
    }
    let (Ok(base), Ok(file)) = (p.dir.canonicalize(), p.dir.join(rel).canonicalize()) else {
        return err(StatusCode::NOT_FOUND, "文件不存在");
    };
    if !file.starts_with(&base) {
        return err(StatusCode::BAD_REQUEST, "路径越界");
    }
    serve_file(&headers, &file).await
}

/// `GET /api/creation/uploads/{file}`: a photo or video sent in a message,
/// for the chat to show it.
async fn uploaded(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    Path(name): Path<String>,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    let mut parts = std::path::Path::new(&name).components();
    if !matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(_)), None)
    ) {
        return err(StatusCode::BAD_REQUEST, "路径越界");
    }
    let file = mgr.root().join(".cr/uploads").join(&name);
    if std::fs::symlink_metadata(&file).map_or(true, |m| !m.is_file()) {
        return err(StatusCode::NOT_FOUND, "文件不存在");
    }
    serve_file(&headers, &file).await
}

/// A file, honouring `Range` so `AVPlayer` can stream and seek.
async fn serve_file(headers: &HeaderMap, file: &std::path::Path) -> Response<Body> {
    let total = match std::fs::metadata(file) {
        Ok(m) if m.is_file() => m.len(),
        _ => return err(StatusCode::NOT_FOUND, "文件不存在"),
    };
    let mut handle = match tokio::fs::File::open(file).await {
        Ok(f) => f,
        Err(_) => return err(StatusCode::NOT_FOUND, "文件不存在"),
    };
    let requested = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let range = requested.and_then(|r| crate::serve::files::byte_range(r, total));
    if requested.is_some() && range.is_none() {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Body::empty())
            .expect("response builder");
    }
    if let Some((start, _)) = range {
        use tokio::io::AsyncSeekExt;
        if handle.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return err(StatusCode::INTERNAL_SERVER_ERROR, "读文件失败");
        }
    }
    let length = range.map_or(total, |(start, end)| end - start + 1);
    let stream = futures_util::stream::try_unfold(
        tokio::io::AsyncReadExt::take(handle, length),
        |mut f| async move {
            use tokio::io::AsyncReadExt;
            let mut buf = vec![0u8; 64 * 1024];
            let n = f.read(&mut buf).await?;
            if n == 0 {
                Ok::<_, std::io::Error>(None)
            } else {
                buf.truncate(n);
                Ok(Some((axum::body::Bytes::from(buf), f)))
            }
        },
    );
    let mut response = Response::builder()
        .status(if range.is_some() {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(
            header::CONTENT_TYPE,
            crate::serve::files::content_type_for(file),
        )
        .header(header::CONTENT_LENGTH, length)
        .header(header::ACCEPT_RANGES, "bytes");
    if let Some((start, end)) = range {
        response = response.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total}"),
        );
    }
    response
        .body(Body::from_stream(stream))
        .expect("response builder")
}

async fn ws(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(mgr): Extension<Mgr>,
    upgrade: WebSocketUpgrade,
) -> Response<Body> {
    let mgr = match guard(&state, &headers, &query, &mgr) {
        Ok(m) => m,
        Err(r) => return r,
    };
    upgrade
        .on_upgrade(move |socket| relay(socket, mgr))
        .into_response()
}

async fn relay(socket: WebSocket, mgr: RunManager) {
    use tokio::sync::broadcast::error::RecvError;
    let (mut tx, mut rx) = socket.split();
    let mut events = mgr.subscribe();
    let hello = |mgr: &RunManager| Message::Text(hello_frame(summaries(mgr)).to_string().into());
    if tx.send(hello(&mgr)).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            ev = events.recv() => {
                let msg = match ev {
                    Ok(v) if v["type"] == "reconnect" => break,
                    Ok(v) => Message::Text(v.to_string().into()),
                    // Fell behind: start the phone over from a full picture.
                    Err(RecvError::Lagged(_)) => hello(&mgr),
                    Err(RecvError::Closed) => break,
                };
                if tx.send(msg).await.is_err() {
                    break;
                }
            }
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CreationConfig;
    use crate::serve::creation::runner::noop_notifier;
    use crate::serve::creation::store::Store;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    struct Srv {
        _tmp: tempfile::TempDir,
        base: String,
        root: std::path::PathBuf,
        http: reqwest::Client,
    }

    async fn serve_fixture() -> Srv {
        serve_fixture_with(None).await
    }

    async fn serve_fixture_with(shushu_url: Option<String>) -> Srv {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("video");
        let x = root.join("projects/demo/x");
        let v1 = x.join("builds/v001");
        let v2 = x.join("builds/v002");
        fs::create_dir_all(&v1).unwrap();
        fs::create_dir_all(v2.join("segments")).unwrap();
        fs::write(x.join("brief.md"), "# 测试项目\n\n## 诉求\n").unwrap();
        fs::write(
            v1.join("manifest.json"),
            r#"{"created":"2026-10-27 10:00:00","duration":8.8}"#,
        )
        .unwrap();
        fs::write(v2.join("manifest.json"), r#"{"created":"2026-10-28 10:00:00","duration":7.0,
            "segments":[{"id":"01_intro","t0":3.0,"dur":4.0,"change":"new","file":"segments/01_intro.mp4"}]}"#).unwrap();
        fs::write(v2.join("out.mp4"), (0u8..=255).collect::<Vec<u8>>()).unwrap();
        fs::write(v2.join("cover_a.png"), b"png").unwrap();
        fs::write(tmp.path().join("secret.txt"), b"nope").unwrap();
        std::os::unix::fs::symlink(tmp.path().join("secret.txt"), x.join("link.txt")).unwrap();
        // A bp that only replies, slowly enough to look busy for a moment.
        let bp = tmp.path().join("bp.sh");
        // Drafting (no tools) answers with a draft; posting just hangs on.
        fs::write(&bp, r#"#!/bin/sh
m=""; prev=""; for a in "$@"; do [ "$prev" = "--model" ] && m="$a"; prev="$a"; done
echo "model=$m" >> "$(dirname "$0")/argv.txt"
case "$*" in
*测试停止制作*) sleep 30;;
*--no-tools*) printf '%s\n' '{"type":"message_update","delta":{"kind":"text","text":"@@draft {\"title\":\"标题\",\"desc\":\"正文\"}\n"}}' '{"type":"agent_end"}'; exit 0;;
*xhs_publish_note*) sleep 30; exit 0;;
esac
sleep 1
printf '%s\n' '{"type":"message_update","delta":{"kind":"text","text":"好的"}}' '{"type":"agent_end"}'
"#).unwrap();
        fs::set_permissions(&bp, fs::Permissions::from_mode(0o755)).unwrap();
        let cfg = CreationConfig {
            root: root.clone(),
            bp: bp.display().to_string(),
            model: "m".into(),
            models: vec!["go/m-flash".into(), "agy/gemini-x".into()],
            shushu_token: shushu_url.as_ref().map(|_| "s".to_string()),
            shushu_url: shushu_url.unwrap_or_default(),
            proxy: None,
            no_proxy: Vec::new(),
            agy: "agy".into(),
            codex: None,
            agent: None,
            claude: None,
        };
        let (tx, _) = tokio::sync::broadcast::channel(64);
        let mgr = RunManager::new(
            cfg,
            Store::open(tmp.path().join("store")),
            tx,
            noop_notifier(),
            false,
        );
        let app = router_with(Some(mgr)).with_state(crate::serve::server::test_state("t"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Srv {
            _tmp: tmp,
            base,
            root,
            http: reqwest::Client::new(),
        }
    }

    impl Srv {
        fn get(&self, path: &str) -> reqwest::RequestBuilder {
            self.http
                .get(format!("{}{path}", self.base))
                .bearer_auth("t")
        }
        fn post(&self, path: &str, body: serde_json::Value) -> reqwest::RequestBuilder {
            self.http
                .post(format!("{}{path}", self.base))
                .bearer_auth("t")
                .json(&body)
        }
    }

    #[tokio::test]
    async fn upload_saves_video_and_image_under_cr_uploads() {
        let s = serve_fixture().await;
        let up = |ct: &str, body: Vec<u8>| {
            s.http
                .post(format!("{}/api/creation/uploads", s.base))
                .bearer_auth("t")
                .header("Content-Type", ct)
                .body(body)
        };
        let video: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
        let r = up("video/quicktime", video.clone()).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        let path = std::path::PathBuf::from(v["path"].as_str().unwrap());
        assert!(path.starts_with(s.root.join(".cr/uploads")), "{path:?}");
        assert_eq!(path.extension().unwrap(), "mov");
        assert_eq!(fs::read(&path).unwrap(), video);
        assert_eq!(v["size"], 3_000_000);

        let r = up("image/jpeg", vec![0xff, 0xd8, 0xff, 1])
            .send()
            .await
            .unwrap();
        let v: Value = r.json().await.unwrap();
        assert!(v["path"].as_str().unwrap().ends_with(".jpg"));

        assert_eq!(
            up("text/plain", b"x".to_vec())
                .send()
                .await
                .unwrap()
                .status(),
            415
        );
        assert_eq!(up("video/mp4", vec![]).send().await.unwrap().status(), 400);
        let r = s
            .http
            .post(format!("{}/api/creation/uploads", s.base))
            .header("Content-Type", "video/mp4")
            .body(vec![1u8])
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
    }

    #[tokio::test]
    async fn uploads_are_served_back_by_name() {
        let s = serve_fixture().await;
        let r = s
            .http
            .post(format!("{}/api/creation/uploads", s.base))
            .bearer_auth("t")
            .header("Content-Type", "video/mp4")
            .body((0u8..100).collect::<Vec<u8>>())
            .send()
            .await
            .unwrap();
        let v: Value = r.json().await.unwrap();
        let path = v["path"].as_str().unwrap();
        let file = path.rsplit('/').next().unwrap();
        let r = s
            .get(&format!("/api/creation/uploads/{file}"))
            .header("Range", "bytes=10-19")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()["content-type"], "video/mp4");
        assert_eq!(
            r.bytes().await.unwrap().to_vec(),
            (10u8..20).collect::<Vec<_>>()
        );
        for bad in ["..%2Fsecret.txt", "missing.mp4"] {
            let st = s
                .get(&format!("/api/creation/uploads/{bad}"))
                .send()
                .await
                .unwrap()
                .status();
            assert!(st == 400 || st == 404, "{bad} → {st}");
        }
    }

    #[tokio::test]
    async fn unauthorized_without_token() {
        let s = serve_fixture().await;
        let r = s
            .http
            .get(format!("{}/api/creation/projects", s.base))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
        let r = s
            .http
            .get(format!("{}/api/creation/projects?token=t", s.base))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
    }

    #[test]
    fn published_platforms_are_each_posted_platform_once_in_order() {
        use crate::serve::creation::model::{PubStatus, Publication};
        let pubd = |platform: &str, status: PubStatus| {
            let mut p = Publication::new("p".into(), "v001".into(), "a".into(), "n".into());
            p.platform = platform.into();
            p.status = status;
            p
        };
        let all = [
            pubd("channels", PubStatus::Published),
            pubd("douyin", PubStatus::Failed),
            pubd("douyin", PubStatus::Published),
            pubd("channels", PubStatus::Published),
            pubd("xhs", PubStatus::Unknown),
        ];
        assert_eq!(published_platforms(&all), vec!["channels", "douyin"]);
    }

    #[tokio::test]
    async fn not_configured_is_503() {
        let app = router_with(None).with_state(crate::serve::server::test_state(""));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let r = reqwest::get(format!("{base}/api/creation/projects"))
            .await
            .unwrap();
        assert_eq!(r.status(), 503);
        let v: serde_json::Value = r.json().await.unwrap();
        assert_eq!(v["error"], "请先在 Mac 上完成设置");
    }

    #[tokio::test]
    async fn a_project_carries_its_tags_in_the_list() {
        let s = serve_fixture().await;
        let r = s
            .post(
                "/api/creation/projects/x/tags",
                serde_json::json!({"tags": ["全占说", " ", "全占说"]}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: serde_json::Value = s
            .get("/api/creation/projects")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["projects"][0]["tags"], serde_json::json!(["全占说"]));
    }

    #[tokio::test]
    async fn list_and_detail_shapes() {
        let s = serve_fixture().await;
        let v: serde_json::Value = s
            .get("/api/creation/projects")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let p = &v["projects"][0];
        assert_eq!(p["name"], "x");
        assert_eq!(p["title"], "测试项目");
        assert_eq!(p["kind"], "video");
        assert_eq!(p["versions"], 2);
        assert_eq!(p["latest"]["version"], "v002");
        assert_eq!(p["latest"]["cover"], "builds/v002/cover_a.png");
        assert_eq!(p["latest"]["output"], "builds/v002/out.mp4");
        assert!(p["finalVersion"].is_null());
        assert!(p["run"].is_null());
        assert_eq!(p["published"], serde_json::json!([]));
        assert!(p["updatedAt"].as_str().unwrap().starts_with("2026-10-28"));
        let d: serde_json::Value = s
            .get("/api/creation/projects/x")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(d["brief"].as_str().unwrap().starts_with("# 测试项目"));
        assert_eq!(d["versionList"][0]["version"], "v002");
        assert_eq!(d["versionList"][0]["segments"][0]["t0"], 3.0);
        assert_eq!(d["versionList"][0]["final"], false);
        assert_eq!(
            s.get("/api/creation/projects/zzz")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }

    #[tokio::test]
    async fn styles_list_with_covers() {
        let s = serve_fixture().await;
        fs::write(
            s.root.join(super::spec::STYLES_FILE),
            r#"{"styles":[{"id":"t","title":"测试风格","summary":"一句话","project":"x"}]}"#,
        )
        .unwrap();
        let v: serde_json::Value = s
            .get("/api/creation/styles")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["styles"][0]["id"], "t");
        assert_eq!(v["styles"][0]["title"], "测试风格");
        assert_eq!(v["styles"][0]["project"], "x");
        assert_eq!(v["styles"][0]["cover"], "builds/v002/cover_a.png");
    }

    #[tokio::test]
    async fn voices_list_without_what_bp_is_told() {
        let s = serve_fixture().await;
        fs::write(
            s.root.join(super::spec::VOICES_FILE),
            r#"{"voices":[{"id":"manbo","title":"曼波","summary":"Fish Audio","spec":"secret detail"}]}"#,
        )
        .unwrap();
        let v: serde_json::Value = s
            .get("/api/creation/voices")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["voices"][0]["id"], "manbo");
        assert_eq!(v["voices"][0]["title"], "曼波");
        assert_eq!(v["voices"][0]["summary"], "Fish Audio");
        assert!(v["voices"][0].get("spec").is_none());
    }

    #[tokio::test]
    async fn media_range_206_and_416() {
        let s = serve_fixture().await;
        let url = "/api/creation/media/x/builds/v002/out.mp4";
        let r = s
            .get(url)
            .header("Range", "bytes=0-9")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()["content-range"], "bytes 0-9/256");
        assert_eq!(r.headers()["accept-ranges"], "bytes");
        assert_eq!(r.headers()["content-type"], "video/mp4");
        assert_eq!(
            r.bytes().await.unwrap().to_vec(),
            (0u8..10).collect::<Vec<_>>()
        );
        let r = s
            .get(url)
            .header("Range", "bytes=999-")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 416);
        let r = s.get(url).send().await.unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(r.bytes().await.unwrap().len(), 256);
    }

    #[tokio::test]
    async fn media_rejects_traversal() {
        let s = serve_fixture().await;
        for path in ["../../secret.txt", "%2e%2e/%2e%2e/secret.txt", "link.txt"] {
            let st = s
                .get(&format!("/api/creation/media/x/{path}"))
                .send()
                .await
                .unwrap()
                .status();
            assert!(st == 400 || st == 404, "{path} → {st}");
        }
        assert_eq!(
            s.get("/api/creation/media/x/builds/v002/missing.mp4")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }

    #[tokio::test]
    async fn stop_requires_auth_targets_one_turn_and_allows_retry() {
        let s = serve_fixture().await;
        let stop = "/api/creation/projects/x/stop";
        let messages = "/api/creation/projects/x/messages";
        assert_eq!(
            s.http
                .post(format!("{}{stop}", s.base))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(s.post(stop, json!({})).send().await.unwrap().status(), 409);
        let reply: Value = s
            .post(messages, json!({"text":"测试停止制作","quotes":[]}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = reply["runId"].as_str().unwrap();
        bp_calls(&s.root.parent().unwrap().join("argv.txt"), 1).await;
        assert_eq!(
            s.post(stop, json!({"runId":"stale"}))
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
        assert_eq!(
            s.post(stop, json!({"runId":id}))
                .send()
                .await
                .unwrap()
                .status(),
            200
        );
        for _ in 0..100 {
            let data: Value = s.get(messages).send().await.unwrap().json().await.unwrap();
            assert_eq!(data["runs"].as_array().unwrap().len(), 1);
            let run = &data["runs"][0];
            if run["status"] == "interrupted" {
                assert_eq!(run["retryable"], true);
                let retry = format!("/api/creation/projects/x/runs/{id}/retry");
                assert_eq!(
                    s.post(&retry, json!({})).send().await.unwrap().status(),
                    200
                );
                assert_eq!(s.post(stop, json!({})).send().await.unwrap().status(), 200);
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("run never stopped");
    }

    #[tokio::test]
    async fn post_message_returns_run_id() {
        let s = serve_fixture().await;
        let r = s
            .post(
                "/api/creation/projects/x/messages",
                serde_json::json!({"text":"","quotes":[]}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let frame = serde_json::json!({"kind":"frame","version":"v002","label":"成片 1.0s","at":1.0,
            "image":"data:image/jpeg;base64,/9j/4AAQ"});
        let v: serde_json::Value = s
            .post(
                "/api/creation/projects/x/messages",
                serde_json::json!({"text":"改快一点","quotes":[frame]}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = v["runId"].as_str().unwrap().to_string();
        assert!(v["interrupted"].is_null());
        let m: serde_json::Value = s
            .get("/api/creation/projects/x/messages")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let run = &m["runs"][0];
        assert_eq!(run["id"], id.as_str());
        assert_eq!(run["text"], "改快一点");
        assert!(run["quotes"][0].get("image").is_none());
        let path = run["quotes"][0]["imagePath"].as_str().unwrap();
        assert!(std::path::Path::new(path).exists());
        assert!(run.get("prompt").is_none());
    }

    /// The fake bp's `model=…` lines, once it has been called `n` times.
    async fn bp_calls(argv: &std::path::Path, n: usize) -> String {
        for _ in 0..100 {
            let text = fs::read_to_string(argv).unwrap_or_default();
            if text.lines().count() >= n {
                return text;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("bp not called {n} times");
    }

    #[tokio::test]
    async fn a_project_made_on_a_chosen_model_keeps_running_on_it() {
        let s = serve_fixture().await;
        let m: serde_json::Value = s
            .get("/api/creation/models")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(m["models"][0]["id"], "", "the default first: {m}");
        assert_eq!(m["models"][1]["id"], "go/m-flash");
        assert_eq!(m["models"][1]["label"], "m-flash");
        // agy runs its own models; the label says so.
        assert_eq!(m["models"][2]["label"], "gemini-x · agy");
        assert_eq!(
            s.post(
                "/api/creation/projects",
                serde_json::json!({"request":"做一个宣传片","model":"nope"})
            )
            .send()
            .await
            .unwrap()
            .status(),
            400
        );
        let v: serde_json::Value = s
            .post(
                "/api/creation/projects",
                serde_json::json!({"request":"做一个宣传片","model":"go/m-flash"}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let name = v["name"].as_str().unwrap().to_string();
        let argv = s._tmp.path().join("argv.txt");
        assert_eq!(bp_calls(&argv, 1).await.trim(), "model=go/m-flash");
        let list: serde_json::Value = s
            .get("/api/creation/projects")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let mine = list["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == name.as_str())
            .unwrap();
        assert_eq!(mine["model"], "go/m-flash");
        // A later round: same model (its session belongs to it).
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        s.post(
            &format!("/api/creation/projects/{name}/messages"),
            serde_json::json!({"text":"再快一点"}),
        )
        .send()
        .await
        .unwrap();
        let text = bp_calls(&argv, 2).await;
        assert_eq!(text.lines().nth(1), Some("model=go/m-flash"), "{text}");
    }

    #[tokio::test]
    async fn create_project_writes_brief_and_starts_run() {
        let s = serve_fixture().await;
        assert_eq!(
            s.post(
                "/api/creation/projects",
                serde_json::json!({"request":"  "})
            )
            .send()
            .await
            .unwrap()
            .status(),
            400
        );
        assert_eq!(
            s.post(
                "/api/creation/projects",
                serde_json::json!({"request":"做一个宣传片","spec":{"ratio":"1:1"}})
            )
            .send()
            .await
            .unwrap()
            .status(),
            400
        );
        let v: serde_json::Value = s
            .post(
                "/api/creation/projects",
                serde_json::json!({"request":"做一个宣传片","spec":{"ratio":"9:16","voice":"yunxi"}}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let name = v["name"].as_str().unwrap();
        assert!(name.starts_with("p-"));
        let brief =
            fs::read_to_string(s.root.join("projects/demo").join(name).join("brief.md")).unwrap();
        assert!(brief.starts_with("# 做一个宣传片"));
        assert!(brief.contains("## 规格"), "{brief}");
        assert!(brief.contains("比例：9:16（1080 × 1920）"), "{brief}");
        assert!(brief.contains("zh-CN-YunxiNeural"), "{brief}");
        let m: serde_json::Value = s
            .get(&format!("/api/creation/projects/{name}/messages"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(m["runs"][0]["kind"], "create");
        assert_eq!(m["runs"][0]["id"], v["runId"]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    async fn creates_in_one_minute_get_their_own_projects() {
        let s = serve_fixture().await;
        let sends = (0..8).map(|i| {
            s.post(
                "/api/creation/projects",
                serde_json::json!({ "request": format!("第{i}个") }),
            )
            .send()
        });
        let mut names = std::collections::HashSet::new();
        for r in futures_util::future::join_all(sends).await {
            let v: serde_json::Value = r.unwrap().json().await.unwrap();
            let name = v["name"].as_str().unwrap().to_string();
            assert!(names.insert(name.clone()), "{name} handed out twice");
        }
        for name in names {
            let brief =
                fs::read_to_string(s.root.join("projects/demo").join(&name).join("brief.md"))
                    .unwrap();
            assert!(brief.starts_with("# 第"), "{brief}");
            assert!(!brief.contains("## 规格"), "no spec, no section: {brief}");
        }
    }

    #[tokio::test]
    async fn delete_running_project_conflicts() {
        let s = serve_fixture().await;
        s.post(
            "/api/creation/projects/x/messages",
            serde_json::json!({"text":"改","quotes":[]}),
        )
        .send()
        .await
        .unwrap();
        let r = s
            .http
            .delete(format!("{}/api/creation/projects/x", s.base))
            .bearer_auth("t")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 409);
    }

    #[tokio::test]
    async fn retry_unknown_or_not_retryable() {
        let s = serve_fixture().await;
        let r = s
            .post(
                "/api/creation/projects/x/runs/nope/retry",
                serde_json::json!({}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
    }

    #[test]
    fn hello_frame_lists_projects() {
        let f = hello_frame(vec![serde_json::json!({"name":"x"})]);
        assert_eq!(f["type"], "hello");
        assert_eq!(f["projects"][0]["name"], "x");
    }

    #[test]
    fn manifest_time_to_rfc3339() {
        let t = local_to_rfc3339("2026-10-28 10:00:00").unwrap();
        assert!(t.ends_with('Z'), "{t}");
        assert!(local_to_rfc3339("garbage").is_none());
    }

    #[tokio::test]
    async fn final_marks_version() {
        let s = serve_fixture().await;
        let r = s
            .post(
                "/api/creation/projects/x/versions/v009/final",
                serde_json::json!({}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
        let r = s
            .post(
                "/api/creation/projects/x/versions/v002/final",
                serde_json::json!({}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let d: serde_json::Value = s
            .get("/api/creation/projects/x")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(d["finalVersion"], "v002");
        assert_eq!(d["versionList"][0]["final"], true);
        assert_eq!(d["versionList"][1]["final"], false);
    }

    async fn with_shushu() -> Srv {
        use crate::serve::creation::shushu::fake::{fake, text};
        let (url, _) = fake(|name, args| match name {
            "list_accounts" if args["platform"] == "channels" => {
                text(json!([{"accountId": "channels:c", "nickname": "yryic",
                    "status": "ok", "statusLabel": "有效"}]))
            }
            // One platform failing leaves the others listed.
            "list_accounts" if args["platform"] == "douyin" => {
                json!({"isError": true, "content": [{"type": "text", "text": "抖音挂了"}]})
            }
            "list_accounts" if args["platform"] == "bilibili" => {
                text(json!([{"accountId": "bilibili:b", "nickname": "全占B",
                    "status": "ok", "statusLabel": "有效"}]))
            }
            "list_accounts" if args["platform"] == "youtube" => {
                text(json!([{"accountId": "youtube:UC1", "nickname": "全占 YT",
                    "status": "ok", "statusLabel": "有效"}]))
            }
            "list_accounts" if args["platform"] == "kuaishou" => {
                text(json!([{"accountId": "kuaishou:k", "nickname": "全占快手",
                    "status": "ok", "statusLabel": "有效"}]))
            }
            "list_accounts" if args["platform"] == "toutiao" || args["platform"] == "weibo" => {
                text(json!([]))
            }
            "list_accounts" => text(json!([{"accountId": "xiaohongshu:a", "nickname": "全占",
                "status": "ok", "statusLabel": "有效"}])),
            "import_cookie" if args["cookie"].as_str().unwrap_or("").contains("sessionid") => text(
                json!({"accountId": format!("{}:1", args["platform"].as_str().unwrap_or("")),
                    "nickname": "全占说", "status": "ok", "statusLabel": "有效"}),
            ),
            "import_cookie" => json!({"isError": true, "content": [{"type": "text",
                "text": "没有认出登录用户：Cookie 可能无效或已过期（抖音）"}]}),
            "set_auto_renew" => text(json!({"accountId": args["accountId"], "autoRenew": args["on"]})),
            "get_account" => text(json!({"accountId": args["accountId"],
                "metricHistory": {"2026-11-28": {"followers": 6321}}})),
            "list_wechats" => text(json!({"wechats": [{"port": 14013, "wechat": "全占"}]})),
            "set_login_wechat" => text(json!({"accountId": args["accountId"],
                "loginWechat": args["wechat"]})),
            "login_start" => text(json!({"open": true, "platform": args["platform"],
                "qr": "https://open.weixin.qq.com/connect/qrcode/u1", "quick": false})),
            _ => text(json!({"posts": []})),
        })
        .await;
        serve_fixture_with(Some(url)).await
    }

    async fn wait_status(s: &Srv, status: &str) -> Value {
        for _ in 0..100 {
            let d: Value = s
                .get("/api/creation/projects/x")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if d["publications"][0]["status"] == status {
                return d;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("never reached {status}");
    }

    #[tokio::test]
    async fn a_login_from_the_phone_hands_its_cookies_to_shushu() {
        let s = with_shushu().await;
        let cookies =
            json!([{"name": "sessionid", "value": "abc", "domain": ".douyin.com", "path": "/"}]);
        let r = s
            .post(
                "/api/creation/accounts/login",
                json!({"platform": "douyin", "cookies": cookies}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["account"]["accountId"], "douyin:1");
        let r = s
            .post(
                "/api/creation/accounts/login",
                json!({"platform": "douyin", "cookies": [{"name": "ttwid", "value": "x"}]}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 502);
        assert!(r.text().await.unwrap().contains("没有认出登录用户"));
        let r = s
            .post(
                "/api/creation/accounts/login",
                json!({"platform": "douyin", "cookies": []}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
    }

    #[tokio::test]
    async fn the_phone_manages_logins_through_shushus_login_tools_only() {
        let s = with_shushu().await;
        let r = s
            .post(
                "/api/creation/shushu/login_start",
                json!({"platform": "channels"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["platform"], "channels");
        assert!(v["qr"].as_str().unwrap().contains("/connect/qrcode/"));
        let r = s
            .post(
                "/api/creation/shushu/list_accounts",
                json!({"platform": "channels"}),
            )
            .send()
            .await
            .unwrap();
        let v: Value = r.json().await.unwrap();
        assert_eq!(v[0]["accountId"], "channels:c");
        let r = s
            .post("/api/creation/shushu/login_refresh", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        // A family member's account is switched off auto renew from the phone.
        let r = s
            .post(
                "/api/creation/shushu/set_auto_renew",
                json!({"platform": "channels", "accountId": "channels:c", "on": false}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["autoRenew"], false);
        // The numbers page reads an account's followers day by day.
        let r = s
            .post(
                "/api/creation/shushu/get_account",
                json!({"platform": "channels", "accountId": "channels:c"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["metricHistory"]["2026-11-28"]["followers"], 6321);
        // With a family member's WeChat open beside the user's, the phone
        // picks which one renews the account.
        let r = s
            .post("/api/creation/shushu/list_wechats", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["wechats"][0]["wechat"], "全占");
        let r = s
            .post(
                "/api/creation/shushu/set_login_wechat",
                json!({"platform": "channels", "accountId": "channels:c", "wechat": "wisdom"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["loginWechat"], "wisdom");
        // Anything that posts, deletes or reads cookies stays off the phone.
        for tool in ["get_cookie", "channels_publish", "remove_account"] {
            let r = s
                .post(&format!("/api/creation/shushu/{tool}"), json!({}))
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 403, "{tool}");
        }
    }

    #[tokio::test]
    async fn the_phone_reaches_the_xianyu_assistant_tools_but_not_delisting() {
        let s = with_shushu().await;
        for tool in [
            "xianyu_assistant_status",
            "xianyu_items",
            "xianyu_set_auto_reply",
            "xianyu_fork_read",
            "xianyu_fork_rewrite",
            "xianyu_fork_publish",
            "xianyu_job",
            "xianyu_broker_overview",
            "xianyu_broker_action",
        ] {
            let r = s
                .post(
                    &format!("/api/creation/shushu/{tool}"),
                    json!({"platform": "xianyu"}),
                )
                .send()
                .await
                .unwrap();
            assert_ne!(r.status(), 403, "{tool}");
        }
        for tool in ["xianyu_delist_item", "xianyu_list_orders"] {
            let r = s
                .post(
                    &format!("/api/creation/shushu/{tool}"),
                    json!({"platform": "xianyu"}),
                )
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 403, "{tool}");
        }
    }

    #[tokio::test]
    async fn publish_accounts_without_token_is_503() {
        let s = serve_fixture().await;
        let r = s
            .get("/api/creation/publish/accounts")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 503);
        assert!(r.json::<Value>().await.unwrap()["error"].as_str().unwrap().contains("设置 → 给 AI 用"));
        let s = with_shushu().await;
        let v: Value = s
            .get("/api/creation/publish/accounts")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["accounts"][0]["nickname"], "全占");
        assert_eq!(v["accounts"][0]["selectable"], true);
        assert_eq!(v["accounts"][0]["platform"], "xiaohongshu");
        assert_eq!(v["accounts"][1]["nickname"], "yryic");
        assert_eq!(v["accounts"][1]["platform"], "channels");
        assert_eq!(v["accounts"][2]["accountId"], "bilibili:b");
        assert_eq!(v["accounts"][2]["platform"], "bilibili");
        assert_eq!(v["accounts"][3]["accountId"], "youtube:UC1");
        assert_eq!(v["accounts"][3]["platform"], "youtube");
        assert_eq!(v["accounts"][4]["accountId"], "kuaishou:k");
        assert_eq!(v["accounts"][4]["platform"], "kuaishou");
        assert_eq!(v["accounts"].as_array().unwrap().len(), 5);
    }

    #[tokio::test]
    async fn detail_lists_publications() {
        let s = with_shushu().await;
        let r = s
            .post(
                "/api/creation/projects/x/versions/v002/publications",
                json!({"accountId": "xiaohongshu:a", "nickname": "全占"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["publication"]["status"], "drafting");
        let d = wait_status(&s, "drafted").await;
        let p = &d["publications"][0];
        assert_eq!(p["title"], "标题");
        assert!(p.get("pgid").is_none());
        // v001 has no video.
        let r = s
            .post(
                "/api/creation/projects/x/versions/v001/publications",
                json!({"accountId": "xiaohongshu:a", "nickname": "全占"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
    }

    #[tokio::test]
    async fn confirm_with_long_title_is_400() {
        let s = with_shushu().await;
        let r = s
            .post(
                "/api/creation/projects/x/publications/nope/confirm",
                json!({"title": "字".repeat(21), "desc": ""}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["error"], "标题要 1–20 个字");
    }

    #[tokio::test]
    async fn send_during_publish_is_accepted() {
        let s = with_shushu().await;
        let v: Value = s
            .post(
                "/api/creation/projects/x/versions/v002/publications",
                json!({"accountId": "xiaohongshu:a", "nickname": "全占"}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = v["publication"]["id"].as_str().unwrap().to_string();
        wait_status(&s, "drafted").await;
        let r = s
            .post(
                &format!("/api/creation/projects/x/publications/{id}/confirm"),
                json!({"title": "标题", "desc": "正文"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let r = s
            .post(
                "/api/creation/projects/x/messages",
                json!({"text": "改快一点"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200, "chat goes on while posting");
        let r = s
            .post(
                &format!("/api/creation/projects/x/publications/{id}/verify"),
                json!({}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400, "still publishing");
    }

    #[tokio::test]
    async fn request_and_account_go_through_the_routes() {
        let s = with_shushu().await;
        let v: Value = s
            .post(
                "/api/creation/projects/x/versions/v002/publications",
                json!({"accountId": "xiaohongshu:a", "nickname": "全占", "request": "发到小红书，用全占"}),
            )
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["publication"]["entries"][0]["text"], "发到小红书，用全占");
        let id = v["publication"]["id"].as_str().unwrap().to_string();
        wait_status(&s, "drafted").await;
        let r = s
            .post(
                &format!("/api/creation/projects/x/publications/{id}/account"),
                json!({"accountId": "xiaohongshu:b", "nickname": "全能薯薯"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["publication"]["nickname"], "全能薯薯");
    }
}
