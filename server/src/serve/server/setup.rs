//! Local, authenticated Mac setup. Only a library path and an agent name
//! cross the UI boundary. Tool paths and MCP credentials remain private.
use super::{is_authed, json_response, AppState};
use crate::config::{self, ConfigFile, CreationConfig};
use crate::serve::creation::agent::{installed, Agent, AGENTS};
use crate::serve::{creation, creation::helper::Mcp, ops};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{ConnectInfo, Query, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
    routing::get,
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{process::Command, sync::RwLock, task::JoinHandle};

const STARTER: [(&str, &str); 4] = [
    ("AGENTS.md", include_str!("../../../starter/AGENTS.md")),
    ("build", include_str!("../../../starter/build")),
    (
        "paiban-render.js",
        include_str!("../../../starter/paiban-render.js"),
    ),
    (
        "creation-voices.json",
        include_str!("../../../starter/creation-voices.json"),
    ),
];

/// Keep the old store layout for the original library. Two libraries can
/// legitimately contain the same project slug or plan name.
fn store_dir(config: &ConfigFile) -> Option<PathBuf> {
    let dir = config::config_dir()?;
    let root = &config.creation.as_ref()?.root;
    if config.original_library.as_ref().is_some_and(|p| p != root) {
        let hash = Sha256::digest(root.as_os_str().as_encoded_bytes());
        return Some(dir.join("libraries").join(format!("{hash:x}")));
    }
    Some(dir)
}

struct Library {
    ops: Option<ops::Ops>,
    clock: Vec<JoinHandle<()>>,
}

impl Library {
    fn open(config: ConfigFile, mcp: &Mcp) -> Self {
        let demo = config.demo.enabled;
        let clock = config.ops.clone().unwrap_or_default();
        ops::set_ours(clock.plans);
        let ops = store_dir(&config).and_then(|dir| {
            let cfg = config.creation?;
            let mgr = creation::init(cfg, &dir, demo);
            let ops = ops::Ops::new(mgr, ops::StateStore::new(dir.join("ops")), mcp.clone());
            ops.set_enabled(!demo && clock.enabled);
            if demo {
                ops.load_demo_followers(&config.demo);
            }
            Some(ops)
        });
        let mut library = Self { ops, clock: vec![] };
        if let Some(ops) = &library.ops {
            if ops.enabled() {
                library.clock.push(ops::hot::spawn_radar(ops.clone()));
                library
                    .clock
                    .push(ops::spawn_ticker(ops.clone(), ops::TICK_EVERY));
            } else {
                eprintln!("ops: 运营时钟已关闭，不排期、不跑热点雷达、不发帖");
            }
        }
        library
    }
}

#[derive(Clone)]
pub(super) struct Workspace(Arc<RwLock<Library>>, Mcp);

impl Workspace {
    pub(super) fn new(config: ConfigFile, port: u16, token: &str) -> Self {
        let mcp = ops::assistant::mcp(port, token);
        Self(Arc::new(RwLock::new(Library::open(config, &mcp))), mcp)
    }

    pub(super) async fn shutdown(&self) {
        if let Some(ops) = &self.0.read().await.ops {
            ops.mgr().shutdown();
        }
    }

    pub(super) fn routes(self, state: AppState) -> Router<AppState> {
        let studio = creation::routes::router()
            .merge(ops::routes::router())
            .route_layer(middleware::from_fn_with_state(
                self.clone(),
                current_library,
            ));
        let settings = Router::new()
            .route("/api/setup", get(status).post(save))
            .route("/api/setup/agents", get(agents))
            .layer(Extension(self))
            .route_layer(middleware::from_fn_with_state(state, local_auth));
        studio.merge(settings)
    }
}

async fn local_auth(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
    req: Request,
    next: Next,
) -> Response {
    if state.token.is_empty() || !is_authed(&state, req.headers(), &q) {
        return json_response(StatusCode::UNAUTHORIZED, json!({"error":"unauthorized"}));
    }
    if !addr.ip().is_loopback() {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({"error":"请在 Mac 本机完成设置"}),
        );
    }
    next.run(req).await
}

// Hold the read lock through the handler, so a write cannot slip between
// checking for active work and swapping both services together.
async fn current_library(State(space): State<Workspace>, mut req: Request, next: Next) -> Response {
    let library = space.0.read().await;
    req.extensions_mut()
        .insert(library.ops.as_ref().map(|o| o.mgr().clone()));
    req.extensions_mut().insert(library.ops.clone());
    next.run(req).await
}

fn info(config: &ConfigFile) -> Value {
    let creation = config.creation.as_ref();
    let path = config::search_path();
    json!({
        "root": creation.map(|c| &c.root),
        "agent": creation.map(|c| c.agent.unwrap_or(if c.model.starts_with("agy/") { Agent::Agy } else { Agent::Bp })),
        "ffmpeg": installed("ffmpeg", &path) && installed("ffprobe", &path),
    })
}

async fn status() -> Response {
    match config::resolve_config() {
        Ok(c) => json_response(StatusCode::OK, info(&c)),
        Err(_) => json_response(
            StatusCode::BAD_REQUEST,
            json!({"error":"无法读取拍板配置，请检查 config.toml"}),
        ),
    }
}

async fn agents() -> Response {
    let cfg = config::resolve_config().unwrap_or_default();
    let path = config::search_path();
    let list = futures_util::future::join_all(
        AGENTS.map(|agent| detect(agent, cfg.creation.as_ref(), &path)),
    )
    .await;
    json_response(
        StatusCode::OK,
        json!({"agents":list, "ffmpeg":info(&cfg)["ffmpeg"]}),
    )
}

// Read status only. Never run a model, initiate login, or send raw CLI
// output (which may include an email address) to the renderer.
async fn detect(agent: Agent, cfg: Option<&CreationConfig>, path: &str) -> Value {
    let bin = agent.bin(cfg);
    if !installed(bin, path) {
        return json!({"id":agent, "status":"missing"});
    }
    // Listing optional tools must not start an unselected private CLI.
    if agent == Agent::Bp && !cfg.is_some_and(|c| c.helper_agent() == Agent::Bp) {
        return json!({"id":agent, "status":"unknown"});
    }
    let args: &[&str] = match agent {
        Agent::Claude => &["auth", "status", "--json"],
        Agent::Codex => &["login", "status"],
        Agent::Bp => &["models"],
        Agent::Agy => &["usage", "--json"],
    };
    let output = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .env("PATH", path)
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .env_remove("CLAUDECODE")
        .output();
    let state = if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(6), output).await {
        let raw = String::from_utf8_lossy(&output.stdout);
        let text = format!("{} {}", raw, String::from_utf8_lossy(&output.stderr)).to_lowercase();
        let data = serde_json::from_str::<Value>(&raw).unwrap_or_default();
        match agent {
            Agent::Claude if data["loggedIn"] == true => "ready",
            Agent::Claude if data["loggedIn"] == false => "signedOut",
            Agent::Codex if output.status.success() && text.contains("logged in") => "ready",
            Agent::Bp if text.contains("no models configured") => "signedOut",
            Agent::Bp if output.status.success() && raw.lines().any(|l| l.contains('/')) => {
                "configured"
            }
            Agent::Agy
                if output.status.success() && !data.is_null() && data.get("error").is_none() =>
            {
                "ready"
            }
            _ if [
                "not logged in",
                "not authenticated",
                "please log in",
                "please sign in",
                "agy login",
            ]
            .iter()
            .any(|s| text.contains(s)) =>
            {
                "signedOut"
            }
            _ => "unknown",
        }
    } else {
        "unknown"
    };
    json!({"id":agent, "status":state})
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    root: PathBuf,
    agent: Agent,
}

fn configure(path: &Path, selection: Selection) -> Result<ConfigFile> {
    use std::os::unix::fs::OpenOptionsExt;
    ensure!(
        selection.root.is_absolute() && selection.root.is_dir(),
        "请选择本机已有的目录"
    );
    let root = selection
        .root
        .canonicalize()
        .context("目录不可用，请重新选择")?;
    let original = fs::read_to_string(path).context("无法读取拍板配置")?;
    let old = config::parse_config(&original)
        .map_err(|_| anyhow::anyhow!("拍板配置格式有误，未覆盖原文件"))?;
    ensure!(!old.demo.enabled, "演示环境不执行");
    ensure!(
        installed(
            selection.agent.bin(old.creation.as_ref()),
            &config::search_path()
        ),
        "制作 Agent 未安装，请重新检测"
    );
    let mut doc = original
        .parse::<toml_edit::DocumentMut>()
        .context("配置格式有误")?;
    if let Some(c) = old.creation {
        let primary = c.root.canonicalize().unwrap_or(c.root);
        if old.original_library.is_none() && primary != root {
            doc["original_library"] = toml_edit::value(primary.to_string_lossy().to_string());
        }
    }
    doc["creation"]["root"] = toml_edit::value(root.to_string_lossy().to_string());
    doc["creation"]["agent"] = toml_edit::value(selection.agent.name());
    let updated = doc.to_string();
    let config = config::parse_config(&updated)?;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    temp.write_all(updated.as_bytes())?;
    temp.as_file().sync_all()?;

    // Only create new files. Roll back our own additions on failure,
    // never touch anything inside an existing library.
    let projects = root.join("projects");
    let mut added = vec![];
    let mut created = false;
    let result = (|| -> Result<()> {
        if !projects.is_dir() {
            for item in fs::read_dir(&root)? {
                if item?.file_name() != ".DS_Store" {
                    bail!("这个目录非空且没有 projects，请选择空目录或已有作品库");
                }
            }
            for (name, content) in STARTER {
                let dest = root.join(name);
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(if name == "build" { 0o755 } else { 0o644 })
                    .open(&dest)?;
                added.push(dest);
                file.write_all(content.as_bytes())?;
            }
            fs::create_dir(&projects)?;
            created = true;
        }
        ensure!(
            fs::read_to_string(path)? == original,
            "配置已在别处更改，请重新打开设置"
        );
        temp.persist(path)?;
        Ok(())
    })();
    if let Err(error) = result {
        if created {
            let _ = fs::remove_dir(&projects);
        }
        for file in added {
            let _ = fs::remove_file(file);
        }
        return Err(error);
    }
    Ok(config)
}

async fn save(
    Extension(space): Extension<Workspace>,
    Json(selection): Json<Selection>,
) -> Response {
    let mut current = space.0.write().await;
    if current.ops.as_ref().is_some_and(ops::Ops::busy_for_setup) {
        return json_response(
            StatusCode::CONFLICT,
            json!({"error":"有制作、发布或运营任务正在进行，请完成后再切换"}),
        );
    }
    let Some(path) = config::config_path() else {
        return json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"error":"找不到配置目录"}),
        );
    };
    match configure(&path, selection) {
        Ok(config) => {
            let response = info(&config);
            for task in current.clock.drain(..) {
                task.abort();
            }
            if let Some(ops) = &current.ops {
                ops.set_enabled(false);
                ops.mgr().reconnect();
            }
            *current = Library::open(config, &space.1);
            json_response(StatusCode::OK, response)
        }
        Err(e) => json_response(StatusCode::BAD_REQUEST, json!({"error":e.to_string()})),
    }
}
