//! `/api/ops/*`: plans, their days and their agent, for the phone.

use super::{check_plan, load_plan, plans, save_plan, Ops, PlanConfig};
use crate::serve::server::{is_authed, json_response, AppState};
use axum::{
    body::Body,
    extract::{Extension, Path, Query, State},
    http::{HeaderMap, Response, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::json;
use std::collections::HashMap;

type Q = Query<HashMap<String, String>>;

pub(super) fn err(status: StatusCode, msg: &str) -> Response<Body> {
    json_response(status, json!({ "error": msg }))
}

pub(super) fn guard(
    state: &AppState,
    headers: &HeaderMap,
    query: &Q,
    ops: &Option<Ops>,
) -> Result<Ops, Response<Body>> {
    if !is_authed(state, headers, query) {
        return Err(err(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    ops.clone()
        .ok_or_else(|| err(StatusCode::SERVICE_UNAVAILABLE, "请先在 Mac 上完成设置"))
}

/// The plan the URL names; 404 for a missing or malformed name.
fn plan_of(ops: &Ops, name: &str) -> Result<PlanConfig, Response<Body>> {
    load_plan(ops.root(), name).ok_or_else(|| err(StatusCode::NOT_FOUND, "没有这个运营计划"))
}

#[cfg(test)]
pub fn router_with(ops: Option<Ops>) -> Router<AppState> {
    router().layer(Extension(ops))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/ops/plans", get(list).post(save))
        .route("/api/ops/plans/{name}", get(detail).put(update))
        .route("/api/ops/plans/{name}/auto", post(auto))
        .route("/api/ops/plans/{name}/messages", post(message))
        .route("/api/ops/tick", post(tick))
        .route("/api/ops/assistant", get(assistant))
        .route("/api/ops/assistant/messages", post(assistant_message))
        .route("/api/ops/assistant/reset", post(assistant_reset))
        .route("/api/ops/plans/{name}/docs", get(docs))
        .route("/api/ops/plans/{name}/posts", get(posts))
        .route("/api/ops/comments", get(comments))
        .route("/api/ops/plans/{name}/comments/reply", post(reply_comments))
        .route("/api/ops/plans/{name}/doc/{*path}", get(doc))
        .route("/api/ops/plans/{name}/items/{id}/confirm", post(confirm))
        .route("/api/ops/plans/{name}/items/{id}/copy", post(copy))
        .route("/api/ops/plans/{name}/items/{id}/retry", post(retry))
        .route("/api/ops/plans/{name}/items/{id}/swap", post(swap))
        .route("/api/ops/plans/{name}/items/{id}/redo", post(redo))
        // Local agents only, like the relay at `/mcp` it sits beside.
        .route("/mcp/ops", post(mcp))
}

async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    let list: Vec<_> = plans(ops.root())
        .into_iter()
        .map(|p| ops.summary(&p))
        .collect();
    json_response(StatusCode::OK, json!({ "plans": list }))
}

/// A plan's model is one creation mode offers (or empty, the default).
fn check_model(ops: &Ops, plan: &PlanConfig) -> Result<(), String> {
    if ops.mgr().models().iter().any(|(id, _)| *id == plan.model) {
        Ok(())
    } else {
        Err(format!("没有这个模型：{}", plan.model))
    }
}

async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Json(plan): Json<PlanConfig>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(e) = check_plan(&plan).and_then(|()| check_model(&ops, &plan)) {
        return err(StatusCode::BAD_REQUEST, &e);
    }
    match save_plan(ops.root(), &plan) {
        Ok(()) => json_response(StatusCode::OK, ops.summary(&plan)),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

async fn detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    match load_plan(ops.root(), &name) {
        Some(plan) => {
            if let Some(mode @ ("open" | "refresh")) = query.get("metrics").map(String::as_str) {
                ops.refresh_metrics(&plan, mode == "refresh");
            }
            json_response(StatusCode::OK, ops.detail(&plan))
        }
        None => err(StatusCode::NOT_FOUND, "没有这个运营计划"),
    }
}

/// Each platform's newest post list with categories, for the numbers page.
async fn posts(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    let plan = match plan_of(&ops, &name) {
        Ok(p) => p,
        Err(r) => return r,
    };
    json_response(StatusCode::OK, super::board::posts(&ops, &plan))
}

/// `GET /api/ops/comments`: each account's unanswered comments and the
/// plan that answers them, as last counted (`counting`: a new count is on).
async fn comments(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    json_response(StatusCode::OK, ops.unreplied_counts())
}

/// `POST /api/ops/plans/{name}/comments/reply`: answer the comments now
/// (in the background; a notification says when there was nothing to do).
async fn reply_comments(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    match ops.reply_now(&name) {
        Ok(()) => json_response(StatusCode::OK, json!({ "started": true })),
        Err(e) => err(StatusCode::CONFLICT, &e),
    }
}

/// `GET /api/ops/plans/{name}/docs`: the journal and the weekly reports,
/// newest report first.
async fn docs(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let dir = super::plan_dir(ops.root(), &name);
    let mut reports: Vec<String> = std::fs::read_dir(dir.join("reports"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".md"))
        .collect();
    reports.sort();
    reports.reverse();
    json_response(
        StatusCode::OK,
        json!({ "journal": "journal.md", "reports": reports.iter().map(|r| format!("reports/{r}")).collect::<Vec<_>>() }),
    )
}

const MARKDOWN_STYLE: &str = "body{font:16px/1.65 -apple-system,'PingFang SC',sans-serif;max-width:760px;margin:0 auto;padding:20px 18px 48px;color:#1d1d1f;background:#fff}
@media (prefers-color-scheme:dark){body{color:#e8e8ed;background:#1c1c1e}code,pre{background:#2c2c2e!important}th,td{border-color:#3a3a3c!important}a{color:#6ab0ff}}
h1,h2,h3{line-height:1.3;margin:1.4em 0 .5em}h1{font-size:1.6em}h2{font-size:1.3em}
code{font:13px ui-monospace,Menlo,monospace;background:#f2f2f5;border-radius:4px;padding:1px 4px}
pre{background:#f2f2f5;border-radius:8px;padding:12px;overflow-x:auto}pre code{background:none;padding:0}
table{border-collapse:collapse;display:block;overflow-x:auto;margin:1em 0}th,td{border:1px solid #d2d2d7;padding:6px 10px;text-align:left}
img{max-width:100%}blockquote{margin:1em 0;padding-left:12px;border-left:3px solid #c7c7cc;color:#6e6e73}";

/// Render the plan's journal and reports for the phone's web view.
fn markdown_page(title: &str, source: &str) -> String {
    use pulldown_cmark::{html, Options, Parser};
    let mut body = String::new();
    html::push_html(&mut body, Parser::new_ext(source, Options::all()));
    let title = title.replace('&', "&amp;").replace('<', "&lt;");
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title}</title><style>{MARKDOWN_STYLE}</style></head><body>{body}</body></html>"
    )
}

/// `GET /api/ops/plans/{name}/doc/{*path}`: one of the plan's Markdown files
/// as a page; nothing outside the plan's folder.
async fn doc(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, path)): Path<(String, String)>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let rel = std::path::Path::new(&path);
    let inside = rel
        .components()
        .all(|c| matches!(c, std::path::Component::Normal(_)));
    if !inside || rel.extension().and_then(|e| e.to_str()) != Some("md") {
        return err(StatusCode::BAD_REQUEST, "只能看计划里的 .md");
    }
    let Ok(text) = std::fs::read_to_string(super::plan_dir(ops.root(), &name).join(rel)) else {
        return err(StatusCode::NOT_FOUND, "还没有这份文档");
    };
    let page = markdown_page(&path, &text);
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
        .body(Body::from(page))
        .expect("response builder")
}

/// `POST /api/ops/tick`: the hourly check (`amux ops tick`, from cronbox).
async fn tick(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    ops.tick_if_free(chrono::Local::now()).await;
    json_response(
        StatusCode::OK,
        json!({ "ok": true, "plans": plans(ops.root()).len() }),
    )
}

type Copy = std::collections::BTreeMap<String, super::PlatformCopy>;

fn item_reply(ops: &Ops, r: Result<super::Item, String>) -> Response<Body> {
    match r {
        Ok(item) => json_response(StatusCode::OK, json!({ "item": ops.item_json(&item) })),
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

/// `PUT /api/ops/plans/{name}`: the whole topic, checked; its name is the URL's.
async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
    Json(mut plan): Json<PlanConfig>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    let old = match plan_of(&ops, &name) {
        Ok(p) => p,
        Err(r) => return r,
    };
    plan.name = name;
    if let Err(e) = check_plan(&plan).and_then(|()| check_model(&ops, &plan)) {
        return err(StatusCode::BAD_REQUEST, &e);
    }
    if let Err(e) = save_plan(ops.root(), &plan) {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
    }
    ops.forget_dropped_platforms(&plan);
    // Turning the switch off this way reopens confirmations too.
    if old.auto_publish && !plan.auto_publish {
        let _ = ops.set_auto_publish(&plan.name, false);
    }
    json_response(StatusCode::OK, ops.summary(&plan))
}

#[derive(serde::Deserialize)]
struct AutoBody {
    on: bool,
}

async fn auto(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
    Json(body): Json<AutoBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    match ops.set_auto_publish(&name, body.on) {
        Ok(plan) => json_response(StatusCode::OK, json!({ "plan": plan })),
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

#[derive(serde::Deserialize)]
struct ConfirmBody {
    version: String,
    #[serde(default)]
    copy: Copy,
}

async fn confirm(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, id)): Path<(String, String)>,
    Json(body): Json<ConfirmBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let r = ops.confirm_and_schedule(&name, &id, &body.version, body.copy, chrono::Local::now());
    item_reply(&ops, r)
}

#[derive(serde::Deserialize)]
struct CopyBody {
    copy: Copy,
}

async fn copy(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, id)): Path<(String, String)>,
    Json(body): Json<CopyBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let r = ops.set_copy(&name, &id, body.copy);
    item_reply(&ops, r)
}

#[derive(serde::Deserialize)]
struct RetryBody {
    platform: String,
}

async fn retry(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, id)): Path<(String, String)>,
    Json(body): Json<RetryBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let r = ops.retry_item_platform(&name, &id, &body.platform).await;
    item_reply(&ops, r)
}

/// `POST …/items/{id}/redo`: make the video again; `{"why"}` (optional)
/// tells the agent what to change.
async fn redo(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, id)): Path<(String, String)>,
    body: Option<Json<SwapBody>>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let why = body.map(|Json(b)| b.why).unwrap_or_default();
    let r = ops.redo_item(&name, &id, &why);
    item_reply(&ops, r)
}

#[derive(serde::Deserialize)]
struct SwapBody {
    #[serde(default)]
    why: String,
}

/// Ask the topic's agent for another subject for an item.
async fn swap(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path((name, id)): Path<(String, String)>,
    Json(body): Json<SwapBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if let Err(r) = plan_of(&ops, &name) {
        return r;
    }
    let Some(item) = ops.state(&name).items.get(&id).cloned() else {
        return err(StatusCode::NOT_FOUND, "没有这一条");
    };
    // The agent only schedules from tomorrow on, and a video being made
    // keeps its subject: swapping those would quietly do nothing, or put a
    // new title on the old video.
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    if item.status != super::ItemStatus::Planned || item.project.is_some() || item.date <= today {
        return err(
            StatusCode::BAD_REQUEST,
            "这一条已经在做或者是今天的，换不了题；要改就在和运营的聊天里说",
        );
    }
    let why = body.why.trim();
    let text = format!(
        "把 {} 这一条（「{}」）换个题{}，只改这一条，写回 schedule.json。",
        item.id,
        item.title(),
        if why.is_empty() {
            String::new()
        } else {
            format!("：{why}")
        }
    );
    match ops.say(&name, super::agent::Ask::Talk(text)) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => err(StatusCode::CONFLICT, &e),
    }
}

#[derive(serde::Deserialize)]
struct MessageBody {
    text: String,
}

async fn message(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Path(name): Path<String>,
    Json(body): Json<MessageBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    let text = body.text.trim().to_string();
    if text.is_empty() {
        return err(StatusCode::BAD_REQUEST, "消息是空的");
    }
    let plan = match plan_of(&ops, &name) {
        Ok(plan) => plan,
        Err(r) => return r,
    };
    match ops.chat(&plan, text) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => err(StatusCode::CONFLICT, &e),
    }
}

/// `GET /api/ops/assistant`: the 运营助手 talk.
async fn assistant(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
) -> Response<Body> {
    match guard(&state, &headers, &query, &ops) {
        Ok(ops) => json_response(StatusCode::OK, ops.assistant_json()),
        Err(r) => r,
    }
}

#[derive(serde::Deserialize)]
struct AssistantBody {
    text: String,
    #[serde(default)]
    agent: Option<String>,
}

/// `POST /api/ops/assistant/messages`: `{text, agent?}`; 409 while it answers.
async fn assistant_message(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Json(body): Json<AssistantBody>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    if body.text.trim().is_empty() {
        return err(StatusCode::BAD_REQUEST, "消息是空的");
    }
    if let Some(a) = body
        .agent
        .as_deref()
        .filter(|a| !super::assistant::AGENTS.contains(a))
    {
        return err(StatusCode::BAD_REQUEST, &format!("不认识的助手：{a}"));
    }
    match ops.assistant_say(&body.text, body.agent.as_deref()) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => err(StatusCode::CONFLICT, &e),
    }
}

/// `POST /api/ops/assistant/reset`: a new talk; 409 while it answers.
async fn assistant_reset(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    match ops.assistant_reset() {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
        Err(e) => err(StatusCode::CONFLICT, &e),
    }
}

/// `POST /mcp/ops`: one JSON-RPC message for the ops tools; 202 for a
/// notification. Needs the token like every other route: the server listens
/// on the LAN for the phone.
async fn mcp(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Q,
    Extension(ops): Extension<Option<Ops>>,
    Json(body): Json<serde_json::Value>,
) -> Response<Body> {
    let ops = match guard(&state, &headers, &query, &ops) {
        Ok(o) => o,
        Err(r) => return r,
    };
    match super::tools::handle(&ops, body).await {
        Some(v) => json_response(StatusCode::OK, v),
        None => axum::response::IntoResponse::into_response(StatusCode::ACCEPTED),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::config::CreationConfig;
    use crate::serve::creation::runner::{noop_notifier, RunManager};
    use crate::serve::creation::store::Store;
    use crate::serve::ops::{Item, ItemStatus};
    use serde_json::Value;

    pub(crate) struct Srv {
        pub _tmp: tempfile::TempDir,
        pub base: String,
        pub ops: Ops,
        pub http: reqwest::Client,
    }

    /// A video repo and an ops store in a temp dir; `bp` is the fake agent.
    pub(crate) async fn serve_with(bp: String) -> Srv {
        serve_full(bp, None, noop_notifier()).await
    }

    /// With a (fake) shushu and a notifier to watch.
    pub(crate) async fn serve_full(
        bp: String,
        shushu_url: Option<String>,
        notifier: crate::serve::creation::runner::Notifier,
    ) -> Srv {
        serve_config(bp, shushu_url, notifier, |_| {}).await
    }

    pub(crate) async fn serve_config(
        bp: String,
        shushu_url: Option<String>,
        notifier: crate::serve::creation::runner::Notifier,
        configure: impl FnOnce(&mut CreationConfig),
    ) -> Srv {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("video");
        std::fs::create_dir_all(root.join("projects/demo")).unwrap();
        let mut cfg = CreationConfig {
            root,
            bp,
            model: "m".into(),
            models: vec!["go2/flash".into()],
            shushu_token: shushu_url.as_ref().map(|_| "s".to_string()),
            shushu_url: shushu_url.unwrap_or_default(),
            proxy: None,
            no_proxy: Vec::new(),
            agy: "agy".into(),
            codex: None,
            agent: None,
            claude: None,
        };
        configure(&mut cfg);
        let (tx, _) = tokio::sync::broadcast::channel(64);
        let mgr = RunManager::new(cfg, Store::open(tmp.path().join("store")), tx, notifier, false);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mcp = super::super::assistant::mcp(listener.local_addr().unwrap().port(), "t");
        let ops = Ops::new(mgr, super::super::StateStore::new(tmp.path().join("ops")), mcp);
        let app = router_with(Some(ops.clone())).with_state(crate::serve::server::test_state("t"));
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Srv {
            _tmp: tmp,
            base,
            ops,
            http: reqwest::Client::new(),
        }
    }

    impl Srv {
        pub fn get(&self, path: &str) -> reqwest::RequestBuilder {
            self.http
                .get(format!("{}{path}", self.base))
                .bearer_auth("t")
        }
        pub fn post(&self, path: &str, body: Value) -> reqwest::RequestBuilder {
            self.http
                .post(format!("{}{path}", self.base))
                .bearer_auth("t")
                .json(&body)
        }
    }

    pub(crate) fn plan_json() -> Value {
        json!({"name": "bxs", "product": "搬小书", "productPath": "/p/xhshub",
               "accountId": "xiaohongshu:b", "nickname": "全能薯薯", "postAt": "20:00",
               "template": "bxs-shorts", "direction": "一天讲一个功能", "diskMinGb": 1})
    }

    pub(crate) fn topic_json() -> Value {
        json!({"name": "qz", "product": "全占说", "template": "p-x",
            "accounts": [
                {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
            "perDay": 4,
            "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                      "weekend": ["10:30", "15:00", "20:00", "22:00"]},
            "diskMinGb": 1})
    }

    fn put(s: &Srv, path: &str, body: Value) -> reqwest::RequestBuilder {
        s.http
            .put(format!("{}{path}", s.base))
            .bearer_auth("t")
            .json(&body)
    }

    /// A topic with one item per status for today.
    async fn topic_srv() -> Srv {
        let s = serve_with("true".into()).await;
        let r = s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        s.ops.with_state("qz", |st| {
            for (n, status) in [
                (1, ItemStatus::Posted),
                (2, ItemStatus::Review),
                (3, ItemStatus::Generating),
                (4, ItemStatus::Planned),
            ] {
                let mut it = Item::planned(&today, n, "t");
                it.status = status;
                it.copy.insert(
                    "douyin".into(),
                    crate::serve::ops::PlatformCopy {
                        title: format!("题{n}"),
                        desc: "正文".into(),
                    },
                );
                st.items.insert(it.id.clone(), it);
            }
            st.limited.insert(format!("{today}#1|douyin"));
        });
        s
    }

    #[tokio::test]
    async fn polling_the_inbox_keeps_legacy_posts_and_does_not_rewrite_the_store() {
        let s = serve_with("true".into()).await;
        let plan = s.ops.root().join("operations/bxs");
        let store = s._tmp.path().join("ops");
        std::fs::create_dir_all(&plan).unwrap();
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(plan.join("plan.toml"), "name = 'bxs'\nproduct = '搬小书'").unwrap();
        let path = store.join("bxs.json");
        let original = r#"{"days":{"2026-11-11":{"date":"2026-11-11","topic":"导出","title":"标题","desc":"正文","status":"posted","publication":"p1","noteUrl":"u","accountId":"xiaohongshu:b","nickname":"搬小书"}},"unrecognized":"keep"}"#;
        std::fs::write(&path, original).unwrap();
        for _ in 0..2 {
            let list: Value = s
                .get("/api/ops/plans")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            let item = &list["plans"][0]["items"][0];
            assert_eq!(item["status"], "posted");
            assert_eq!(item["posts"]["xiaohongshu"]["publication"], "p1");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
    }

    #[tokio::test]
    async fn posts_give_each_platforms_latest_list_with_categories() {
        let s = topic_srv().await;
        let dir = s.ops.root().join("operations/qz");
        let older = json!([{"id": "x", "title": "旧的", "metrics": {"views": 1}}]);
        std::fs::write(
            dir.join("metrics/2026-11-01-douyin.json"),
            older.to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("metrics/2026-11-02-douyin.json"),
            json!([
                {"id": "a", "title": "登月", "text": "很长的正文", "visibility": "public", "publishedAt": 1795800000000_i64,
                 "coverUrl": "https://c", "metrics": {"views": 2900, "likes": 3, "favorites": 9}},
                {"id": "b", "text": "第一行\n第二行", "visibility": "private", "publishedAt": "2026-11-02T01:00:00Z",
                 "metrics": {"views": 5}}
            ])
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("categories.json"),
            json!({"a": "真假之谜"}).to_string(),
        )
        .unwrap();
        let d: Value = s
            .get("/api/ops/plans/qz/posts")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let dy = &d["platforms"]["douyin"];
        assert_eq!(dy["day"], "2026-11-02");
        let posts = dy["posts"].as_array().unwrap();
        assert_eq!(posts.len(), 2);
        assert_eq!(posts[0]["title"], "登月");
        assert_eq!(posts[0]["category"], "真假之谜");
        assert_eq!(posts[0]["metrics"]["favorites"], 9);
        assert_eq!(posts[0]["publishedAt"], 1795800000000_i64);
        assert!(posts[0].get("text").is_none(), "no long text on the phone");
        assert_eq!(posts[1]["title"], "第一行");
        assert_eq!(posts[1]["visibility"], "private");
        assert!(d["platforms"]["channels"]["posts"]
            .as_array()
            .unwrap()
            .is_empty());
        let r = s.get("/api/ops/plans/nope/posts").send().await.unwrap();
        assert_eq!(r.status(), 404);
    }

    #[tokio::test]
    async fn board_reads_once_with_clock_off_and_refreshes_on_demand() {
        use crate::serve::creation::shushu::fake::{fake, text};
        let (url, calls) = fake(|tool, _| {
            assert!(matches!(tool, "douyin_list_videos" | "channels_list_posts"));
            text(json!({"posts": [
                {"id":"1", "metrics":{"views":42}, "publishedAt":chrono::Utc::now()},
                {"id":"2", "metrics":{"views":99}, "visibility":"private"}
            ]}))
        })
        .await;
        let s = serve_full("false".into(), Some(url), noop_notifier()).await;
        s.ops.set_enabled(false);
        assert_eq!(
            s.post("/api/ops/plans", topic_json())
                .send()
                .await
                .unwrap()
                .status(),
            200
        );
        for (query, count) in [
            ("?metrics=open", 2),
            ("", 2),
            ("?metrics=open", 2),
            ("?metrics=refresh", 4),
        ] {
            let mut d: Value = s
                .get(&format!("/api/ops/plans/qz{query}"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            for _ in 0..100 {
                if d["stats"]
                    .as_object()
                    .unwrap()
                    .values()
                    .all(|a| a["loading"] == false)
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                d = s
                    .get("/api/ops/plans/qz")
                    .send()
                    .await
                    .unwrap()
                    .json()
                    .await
                    .unwrap();
            }
            assert_eq!(d["stats"]["channels"]["viewsTotal"], 42);
            assert_eq!(d["stats"]["douyin"]["best"][0]["views"], 42);
            assert_eq!(calls.lock().unwrap().len(), count);
        }
        assert!(!s.ops.enabled());
    }

    #[tokio::test]
    async fn detail_lists_items_direction_stats_and_limits() {
        let s = topic_srv().await;
        let dir = s.ops.root().join("operations/qz");
        std::fs::write(
            dir.join("journal.md"),
            "# 工作日志\n\n## 11-10\n今天的方向：旧的\n\n## 11-11\n今天的方向：继续真假之谜，依据……\n",
        )
        .unwrap();
        let now = chrono::Utc::now();
        let day = |d: i64| (now - chrono::Duration::days(d)).to_rfc3339();
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        std::fs::write(
            dir.join(format!("metrics/{today}-douyin.json")),
            json!([
                {"id": "a", "title": "登月", "publishedAt": day(1), "metrics": {"views": 2900, "collects": 9}},
                {"id": "b", "title": "黄仁勋", "publishedAt": day(2), "metrics": {"views": 2500, "collects": 10}},
                {"id": "c", "title": "道西", "publishedAt": day(2), "metrics": {"views": 22, "collects": 1}},
                {"id": "d", "title": "很久以前", "publishedAt": day(60), "metrics": {"views": 99999}}
            ])
            .to_string(),
        )
        .unwrap();
        let d: Value = s
            .get("/api/ops/plans/qz")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(d["items"].as_array().unwrap().len(), 4);
        assert_eq!(d["items"][1]["title"], "题2");
        assert!(d["direction"]["text"]
            .as_str()
            .unwrap()
            .starts_with("继续真假之谜"));
        let views = d["stats"]["douyin"]["views7d"].as_array().unwrap();
        assert_eq!(views.len(), 7);
        assert_eq!(
            views.iter().map(|v| v.as_u64().unwrap()).sum::<u64>(),
            2900 + 2500 + 22
        );
        assert_eq!(d["stats"]["douyin"]["median30d"], 2500);
        assert_eq!(d["best"][0]["title"], "登月");
        assert_eq!(d["best"].as_array().unwrap().len(), 3);
        assert_eq!(d["limits"][0]["platform"], "douyin");
        assert_eq!(d["limits"][0]["title"], "题1");
        assert_eq!(d["autoPublish"], false);
    }

    #[tokio::test]
    async fn the_board_shows_an_item_moved_from_an_older_day() {
        let s = topic_srv().await;
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        s.ops.with_state("qz", |st| {
            let mut it = Item::planned("2026-01-01", 1, "old");
            it.status = ItemStatus::Review;
            it.post_at = format!("{today}T21:45");
            st.items.insert(it.id.clone(), it);
        });
        let d: Value = s
            .get("/api/ops/plans/qz")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(d["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == "2026-01-01#1"));
    }

    #[tokio::test]
    async fn switching_auto_off_by_saving_the_topic_reopens_confirmations() {
        let s = topic_srv().await;
        s.ops.set_auto_publish("qz", true).unwrap();
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        s.ops.with_state("qz", |st| {
            st.items.get_mut(&format!("{today}#2")).unwrap().status = ItemStatus::Confirmed
        });
        let mut t = topic_json();
        t["autoPublish"] = json!(false);
        let r = put(&s, "/api/ops/plans/qz", t).send().await.unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(
            s.ops.state("qz").items[&format!("{today}#2")].status,
            ItemStatus::Review
        );
    }

    #[tokio::test]
    async fn taking_a_platform_off_the_topic_stops_its_waiting_posts() {
        let s = topic_srv().await;
        let id = format!("{}#2", chrono::Local::now().format("%Y-%m-%d"));
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut(&id).unwrap();
            it.status = ItemStatus::Confirmed;
            for p in ["douyin", "channels"] {
                it.posts.insert(
                    p.into(),
                    crate::serve::ops::PlatformPost {
                        due: String::new(),
                        status: ItemStatus::Planned,
                        account_id: format!("{p}:1"),
                        nickname: "全占说".into(),
                        publication: None,
                        url: None,
                        error: None,
                        retries: 0,
                    },
                );
            }
        });
        let mut t = topic_json();
        t["accounts"] =
            json!([{"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"}]);
        let r = put(&s, "/api/ops/plans/qz", t).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let posts: Vec<String> = s.ops.state("qz").items[&id].posts.keys().cloned().collect();
        assert_eq!(posts, ["douyin"]);
    }

    #[tokio::test]
    async fn a_failed_video_can_be_redone_by_route() {
        let s = topic_srv().await;
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        s.ops.with_state("qz", |st| {
            st.items.get_mut(&format!("{today}#3")).unwrap().status = ItemStatus::Failed
        });
        let r = s
            .post(
                &format!("/api/ops/plans/qz/items/{today}%233/redo"),
                json!({}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        // Back in the queue (it may already be being made again).
        assert!(matches!(
            s.ops.state("qz").items[&format!("{today}#3")].status,
            ItemStatus::Planned | ItemStatus::Generating
        ));
    }

    #[tokio::test]
    async fn the_direction_reads_a_heading_with_a_list_and_stats_skip_hidden_posts() {
        let s = topic_srv().await;
        let dir = s.ops.root().join("operations/qz");
        std::fs::write(
            dir.join("journal.md"),
            "## 11-10\n\n**今天的方向和依据**：\n- 依据：近 30 天真假之谜 6 条\n- 方向：五类都铺开\n\n**明天排期**：\n1. 气候大会\n",
        )
        .unwrap();
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let day = (chrono::Utc::now() - chrono::Duration::days(2)).to_rfc3339();
        std::fs::write(
            dir.join(format!("metrics/{today}-douyin.json")),
            json!([
                {"id": "a", "title": "公开的", "visibility": "public", "publishedAt": day, "metrics": {"views": 100}},
                {"id": "b", "title": "藏起来的", "visibility": "private", "publishedAt": day, "metrics": {"views": 99999}}
            ])
            .to_string(),
        )
        .unwrap();
        let d: Value = s
            .get("/api/ops/plans/qz")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let text = d["direction"]["text"].as_str().unwrap();
        assert!(
            text.contains("依据：近 30 天真假之谜 6 条") && text.contains("方向：五类都铺开"),
            "{text}"
        );
        assert!(!text.contains("气候大会"), "{text}");
        assert_eq!(d["best"].as_array().unwrap().len(), 1);
        assert_eq!(d["best"][0]["title"], "公开的");
    }

    #[tokio::test]
    async fn auto_switch_persists() {
        let s = topic_srv().await;
        let r = s
            .post("/api/ops/plans/qz/auto", json!({"on": true}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let text = std::fs::read_to_string(s.ops.root().join("operations/qz/plan.toml")).unwrap();
        assert!(text.contains("autoPublish = true"), "{text}");
    }

    #[tokio::test]
    async fn copy_retry_and_swap_routes_work() {
        let s = topic_srv().await;
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let item = |n: u32| format!("/api/ops/plans/qz/items/{today}%23{n}");
        let r = s
            .post(
                &format!("{}/copy", item(2)),
                json!({"copy": {"douyin": {"title": "改过的", "desc": "新正文"}}}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(
            s.ops.state("qz").items[&format!("{today}#2")].copy["douyin"].title,
            "改过的"
        );
        // Posted: its copy is history.
        let r = s
            .post(&format!("{}/copy", item(1)), json!({"copy": {}}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        // Nothing failed: nothing to retry.
        let r = s
            .post(&format!("{}/retry", item(1)), json!({"platform": "douyin"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        // Today's, or one being made: too late to swap.
        let r = s
            .post(&format!("{}/swap", item(4)), json!({"why": "别做战争"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let r = s
            .post(&format!("{}/swap", item(2)), json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let tomorrow = (chrono::Local::now() + chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        s.ops.with_state("qz", |st| {
            let it = Item::planned(&tomorrow, 1, "t");
            st.items.insert(it.id.clone(), it);
        });
        let r = s
            .post(
                &format!("/api/ops/plans/qz/items/{tomorrow}%231/swap"),
                json!({"why": "别做战争"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let r = s
            .post(
                &format!("{}/confirm", item(2)),
                json!({"version": "v009", "copy": {}}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400, "no such version");
    }

    #[tokio::test]
    async fn bad_topic_is_rejected_and_a_good_one_saved() {
        let s = topic_srv().await;
        let mut bad = topic_json();
        bad["accounts"][1]["platform"] = json!("douyin");
        let r = put(&s, "/api/ops/plans/qz", bad).send().await.unwrap();
        assert_eq!(r.status(), 400);
        let mut good = topic_json();
        good["positioning"] = json!("新定位");
        let r = put(&s, "/api/ops/plans/qz", good).send().await.unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(load_plan(s.ops.root(), "qz").unwrap().positioning, "新定位");
    }

    #[tokio::test]
    async fn plans_are_created_listed_and_shown() {
        let s = serve_with("true".into()).await;
        let r = s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = s
            .get("/api/ops/plans")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["plans"][0]["plan"]["name"], "bxs");
        assert_eq!(v["plans"][0]["plan"]["nickname"], "全能薯薯");
        let d: Value = s
            .get("/api/ops/plans/bxs")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(d["plan"]["postAt"], "20:00");
        assert!(d["items"].as_array().unwrap().is_empty());
        assert!(d["messages"].as_array().unwrap().is_empty());
        let r = s.get("/api/ops/plans/nope").send().await.unwrap();
        assert_eq!(r.status(), 404);
        let mut bad = plan_json();
        bad["name"] = json!("搬小书");
        let r = s.post("/api/ops/plans", bad).send().await.unwrap();
        assert_eq!(r.status(), 400);
    }

    #[tokio::test]
    async fn tick_answers_with_the_number_of_plans() {
        let s = serve_with("true".into()).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        let v: Value = s
            .post("/api/ops/tick", json!({}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["plans"], 1);
    }

    #[tokio::test]
    async fn the_journal_and_reports_open_as_pages() {
        let s = serve_with("true".into()).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        let dir = s.ops.root().join("operations/bxs");
        std::fs::write(
            dir.join("reports/2026-11-07.md"),
            "# 第一周\n\n| 平台 | 播放 |\n|---|---|\n| 抖音 | 42 |\n",
        )
        .unwrap();
        std::fs::write(dir.join("reports/2026-11-14.md"), "# 第二周").unwrap();
        let v: Value = s
            .get("/api/ops/plans/bxs/docs")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            v["reports"],
            json!(["reports/2026-11-14.md", "reports/2026-11-07.md"])
        );
        let r = s
            .get("/api/ops/plans/bxs/doc/reports/2026-11-07.md")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(r.headers()["content-type"], "text/html; charset=utf-8");
        let html = r.text().await.unwrap();
        assert!(html.contains("<meta name=\"viewport\""));
        assert!(html.contains("<title>reports/2026-11-07.md</title>"));
        assert!(html.contains("<h1>第一周</h1>"));
        assert!(html.contains("<table>"));
        let r = s
            .get("/api/ops/plans/bxs/doc/journal.md")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let r = s
            .get("/api/ops/plans/bxs/doc/plan.toml")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let r = s
            .get("/api/ops/plans/bxs/doc/..%2F..%2Fsecret.md")
            .send()
            .await
            .unwrap();
        assert_ne!(r.status(), 200);
    }

    #[tokio::test]
    async fn plan_names_from_the_url_cannot_leave_the_plan() {
        let s = serve_with("true".into()).await;
        let r = s
            .get("/api/ops/plans/..%2F..%2Fsecret/doc/x.md")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
        let r = s.get("/api/ops/plans/..%2Fx/docs").send().await.unwrap();
        assert_eq!(r.status(), 404);
        let r = s
            .post(
                "/api/ops/plans/..%2F..%2Fevil/days/2026-11-01/confirm",
                json!({"version": "v001", "title": "t", "desc": ""}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
        let r = s
            .post(
                "/api/ops/plans/nope/days/2026-11-01/confirm",
                json!({"version": "v001", "title": "t", "desc": ""}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
        let leftovers: Vec<_> = std::fs::read_dir(s._tmp.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert!(
            !leftovers
                .iter()
                .any(|n| n.to_string_lossy().contains("evil")),
            "{leftovers:?}"
        );
        assert!(!s._tmp.path().join("ops/nope.json").exists());
    }
}
