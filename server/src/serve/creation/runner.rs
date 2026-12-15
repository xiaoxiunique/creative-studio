//! One bp per turn, per project: spawn, follow, interrupt-and-merge, finish.
//!
//! Each project has at most one active run. A message that arrives while one
//! is active interrupts it (SIGTERM to its process group, SIGKILL after 3 s)
//! and, once it has exited, everything asked for is redone as one merged run.
//! State lives here and in the [`Store`]; the phone only renders it.

use super::agent::{installed, Agent, AGENTS};
use super::events::{RunParser, Update};
use super::index::{self, ProjectRef};
use super::model::{Quote, Run, RunKind, RunOrigin, RunStatus};
use super::prompt;
use super::store::{recover_after_restart, ProjectRecord, Store};
use crate::config::CreationConfig;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::broadcast;

/// `(title, body, project)` when a run ends; APNs in production.
pub type Notifier = Arc<dyn Fn(&str, &str, &str) + Send + Sync>;

#[cfg(test)]
pub fn noop_notifier() -> Notifier {
    Arc::new(|_, _, _| {})
}

#[derive(Debug)]
pub enum CreationError {
    NotFound,
    Busy,
    NotRetryable,
    Io(String),
    /// A post is going out; it must not be interrupted.
    Publishing,
    Invalid(String),
    Shushu(String),
    NoShushu,
}

#[derive(Debug)]
pub struct SubmitResult {
    pub run_id: String,
    /// The run this message interrupted, if one was going.
    pub interrupted: Option<String>,
}

const INTERRUPT_GRACE: Duration = Duration::from_secs(3);
const BROADCAST_EVERY: Duration = Duration::from_millis(250);
const DEFAULT_ETA_SECS: u64 = 60;
/// What bp, and agy, say when the session asked to resume is gone.
pub(super) const LOST_SESSION: [&str; 4] = [
    "no session matching", "error: conversation \"", "No conversation found with session ID", "no rollout found for thread",
];

#[derive(Default)]
pub(super) struct ProjectState {
    pub(super) rec: ProjectRecord,
    /// The running bp's process group.
    pgid: Option<i32>,
    /// Messages that arrived while the active run was being interrupted.
    pending: Vec<(String, Vec<Quote>)>,
    /// The id the merged run will get, handed out to those messages.
    merged_id: Option<String>,
}

impl ProjectState {
    /// A post is on its way out: nothing else may start or interrupt.
    pub(super) fn publishing(&self) -> bool {
        use super::model::PubStatus;
        self.rec
            .publications
            .iter()
            .any(|p| p.status == PubStatus::Publishing)
    }

}

pub(super) struct Inner {
    demo: bool,
    pub(super) cfg: CreationConfig,
    pub(super) store: Store,
    pub(super) tx: broadcast::Sender<serde_json::Value>,
    pub(super) notifier: Notifier,
    projects: Mutex<HashMap<String, ProjectState>>,
}

#[derive(Clone)]
pub struct RunManager {
    pub(super) inner: Arc<Inner>,
}

/// What one bp process has told us so far, beyond the run itself.
struct Drive {
    stages: i32,
    saw_stage: bool,
    ended: bool,
    error: Option<String>,
    last_sent: Instant,
}

pub(super) fn new_id() -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let mut b = [0u8; 4];
    let _ = getrandom::getrandom(&mut b);
    format!(
        "{:08x}{:02x}",
        u32::from_le_bytes(b),
        N.fetch_add(1, Ordering::Relaxed) % 256
    )
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

fn secs_between(a: &str, b: &str) -> Option<f64> {
    let a = chrono::DateTime::parse_from_rfc3339(a).ok()?;
    let b = chrono::DateTime::parse_from_rfc3339(b).ok()?;
    Some((b - a).num_milliseconds() as f64 / 1000.0)
}

fn build_entries(p: &ProjectRef) -> HashSet<String> {
    std::fs::read_dir(p.dir.join("builds"))
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Version directories this run created but never finished (no manifest).
fn remove_partial_builds(p: &ProjectRef, before: &HashSet<String>) {
    for name in build_entries(p).difference(before) {
        let dir = p.dir.join("builds").join(name);
        if name.starts_with('v') && dir.is_dir() && !dir.join("manifest.json").exists() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

fn set_status(run: &mut Run, s: RunStatus) {
    // An interrupt in flight wins over anything the dying process still says.
    if run.status != RunStatus::Interrupting {
        run.status = s;
    }
}

fn apply_stage(run: &mut Run, stage: String, d: &mut Drive) {
    if run.stage.as_deref() == Some(stage.as_str()) {
        return;
    }
    d.stages += 1;
    run.progress = run.progress.max(0.9 * (1.0 - 0.6f64.powi(d.stages)));
    if stage == "渲染画面" {
        run.progress = run.progress.max(0.6);
    }
    run.stage = Some(stage);
    set_status(run, RunStatus::Working);
}

/// What the push says when a run ends; `None` for turns that never reach the
/// user (an interrupted one is replaced by its merged run).
fn notification_body(run: &Run) -> Option<String> {
    match run.status {
        RunStatus::Done => {
            let n = run
                .version
                .as_deref()
                .and_then(|v| v.trim_start_matches('v').parse::<u64>().ok())?;
            Some(format!("第 {n} 版好了"))
        }
        RunStatus::Failed => Some("这一轮没做成，点开看看".into()),
        RunStatus::Replied => Some("回复了你".into()),
        _ => None,
    }
}

fn push_quotes(into: &mut Vec<Quote>, more: Vec<Quote>) {
    for q in more {
        if !into.contains(&q) {
            into.push(q);
        }
    }
}

impl RunManager {
    pub fn new(
        cfg: CreationConfig,
        store: Store,
        tx: broadcast::Sender<serde_json::Value>,
        notifier: Notifier,
        demo: bool,
    ) -> Self {
        // Demo records are loaded lazily. Never recover a turn or signal a
        // process group named in a copied record.
        let projects = if demo {
            HashMap::new()
        } else {
            Self::recover(&store)
        };
        RunManager {
            inner: Arc::new(Inner {
                demo,
                cfg,
                store,
                tx,
                notifier,
                projects: Mutex::new(projects),
            }),
        }
    }

    pub fn is_demo(&self) -> bool {
        self.inner.demo
    }

    fn recover(store: &Store) -> HashMap<String, ProjectState> {
        let mut projects = HashMap::new();
        for name in store.names() {
            let mut rec = store.load(&name);
            // A bp the previous amux left running (it died without its
            // signal handler: kill -9, a panic) would race a retry.
            for run in rec.runs.iter_mut().filter(|r| r.status.is_active()) {
                if let Some(pgid) = run.pgid.take() {
                    unsafe {
                        if libc::killpg(pgid, 0) == 0 {
                            libc::killpg(pgid, libc::SIGKILL);
                        }
                    }
                }
            }
            for p in rec.publications.iter().filter(|p| p.status.is_active()) {
                if let Some(pgid) = p.pgid {
                    unsafe {
                        if libc::killpg(pgid, 0) == 0 {
                            libc::killpg(pgid, libc::SIGKILL);
                        }
                    }
                }
            }
            if recover_after_restart(&mut rec) {
                let _ = store.save(&name, &rec);
            }
            projects.insert(
                name,
                ProjectState {
                    rec,
                    ..Default::default()
                },
            );
        }
        projects
    }

    pub fn root(&self) -> &Path {
        &self.inner.cfg.root
    }

    /// The models a new project may be made on: the default (`""`) first,
    /// then `[creation] models`, as (id, label).
    pub fn models(&self) -> Vec<(String, String)> {
        let short = |m: &str| match m.strip_prefix("agy/") {
            Some(agy) => format!("{agy} · agy"),
            None => m.rsplit('/').next().unwrap_or(m).to_string(),
        };
        let cfg = &self.inner.cfg;
        let default = if let Some(agent) = cfg.agent {
            format!("默认（{}）", agent.label())
        } else if cfg.model.trim().is_empty() {
            "跟随 bp 配置".to_string()
        } else {
            format!("默认（{}）", short(&self.inner.cfg.model))
        };
        let mut out = vec![(String::new(), default)];
        for m in &cfg.models {
            let label = Agent::from_id(m).map(|a| a.label().to_string()).unwrap_or_else(|| short(m));
            out.push((m.clone(), label));
        }
        if let Some(default) = cfg.agent {
            let path = crate::config::search_path();
            for agent in AGENTS {
                if agent != default && !cfg.models.contains(&agent.id()) && installed(agent.bin(Some(cfg)), &path) {
                    out.push((agent.id(), agent.label().to_string()));
                }
            }
        }
        out
    }

    /// Make `name` on `model` from now on; `""` is the default.
    pub fn set_model(&self, name: &str, model: &str) -> Result<(), CreationError> {
        if !self.models().iter().any(|(id, _)| id == model) {
            return Err(CreationError::Invalid(format!("没有这个模型：{model}")));
        }
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        // Pin the default at creation. Later changes in settings must never
        // pass one CLI's session ID to another.
        st.rec.model = if model.is_empty() {
            self.inner.cfg.agent.map(Agent::id)
        } else {
            Some(model.to_string())
        };
        self.inner
            .store
            .save(name, &st.rec)
            .map_err(|e| CreationError::Io(e.to_string()))
    }

    pub fn notify(&self, title: &str, body: &str, project: &str) {
        (self.inner.notifier)(title, body, project)
    }

    pub fn store(&self) -> &Store {
        &self.inner.store
    }

    pub fn subscribe(&self) -> broadcast::Receiver<serde_json::Value> {
        self.inner.tx.subscribe()
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, HashMap<String, ProjectState>> {
        self.inner
            .projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn state<'a>(
        &self,
        map: &'a mut HashMap<String, ProjectState>,
        name: &str,
    ) -> &'a mut ProjectState {
        map.entry(name.to_string()).or_insert_with(|| ProjectState {
            rec: self.inner.store.load(name),
            ..Default::default()
        })
    }

    pub(super) fn save(&self, name: &str, st: &ProjectState) {
        if let Err(e) = self.inner.store.save(name, &st.rec) {
            eprintln!("creation: saving {name}: {e}");
        }
    }

    fn broadcast_run(&self, name: &str, run: &Run) {
        let _ = self
            .inner
            .tx
            .send(json!({"type": "run", "project": name, "run": run.api_json()}));
    }

    pub(super) fn project(&self, name: &str) -> Result<ProjectRef, CreationError> {
        index::find_project(&self.inner.cfg.root, name).ok_or(CreationError::NotFound)
    }

    pub async fn submit(
        &self,
        name: &str,
        kind: RunKind,
        text: String,
        quotes: Vec<Quote>,
    ) -> Result<SubmitResult, CreationError> {
        self.submit_from(name, kind, text, quotes, RunOrigin::Request)
    }

    pub fn submit_automatic(
        &self,
        name: &str,
        text: String,
        origin: RunOrigin,
    ) -> Result<SubmitResult, CreationError> {
        self.submit_from(name, RunKind::Feedback, text, vec![], origin)
    }

    fn submit_from(
        &self,
        name: &str,
        kind: RunKind,
        text: String,
        quotes: Vec<Quote>,
        origin: RunOrigin,
    ) -> Result<SubmitResult, CreationError> {
        let p = self.project(name)?;
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        if let Some(i) = st.rec.runs.iter().rposition(|r| r.status.is_active()) {
            if origin != RunOrigin::Request
                || (st.rec.runs[i].status == RunStatus::Interrupting && st.pending.is_empty())
            {
                return Err(CreationError::Busy); // Explicit stop: don't silently restart it.
            }
            let active_id = st.rec.runs[i].id.clone();
            st.pending.push((text, quotes));
            let merged = st.merged_id.get_or_insert_with(new_id).clone();
            if st.rec.runs[i].status != RunStatus::Interrupting {
                self.interrupt(name, st, i);
            }
            return Ok(SubmitResult {
                run_id: merged,
                interrupted: Some(active_id),
            });
        }
        let root = &self.inner.cfg.root;
        let mut run = Run::new(new_id(), kind, text.clone(), quotes.clone());
        run.origin = origin;
        run.prompt = match kind {
            RunKind::Create => prompt::create_prompt(&p, root, &quotes, &[], false),
            RunKind::Feedback => prompt::feedback_prompt(&p, root, &[text], &quotes, false),
        };
        let run_id = run.id.clone();
        self.start(name, &p, st, run);
        Ok(SubmitResult {
            run_id,
            interrupted: None,
        })
    }

    pub async fn retry(&self, name: &str, run_id: &str) -> Result<String, CreationError> {
        let p = self.project(name)?;
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        if st.rec.runs.iter().any(|r| r.status.is_active()) {
            return Err(CreationError::Busy);
        }
        let old = st
            .rec
            .runs
            .iter_mut()
            .find(|r| r.id == run_id)
            .ok_or(CreationError::NotFound)?;
        let retryable =
            matches!(old.status, RunStatus::Failed | RunStatus::Interrupted) && old.retryable;
        if !retryable {
            return Err(CreationError::NotRetryable);
        }
        old.retryable = false;
        let old = old.clone();
        self.broadcast_run(name, &old);
        let mut run = Run::new(new_id(), old.kind, old.text, old.quotes);
        run.origin = old.origin;
        run.request_texts = old.request_texts;
        run.prompt = if old.prompt.starts_with(prompt::retry_prefix()) {
            old.prompt
        } else {
            format!("{}{}", prompt::retry_prefix(), old.prompt)
        };
        let id = run.id.clone();
        self.start(name, &p, st, run);
        Ok(id)
    }

    pub fn record(&self, name: &str) -> ProjectRecord {
        let mut map = self.lock();
        self.state(&mut map, name).rec.clone()
    }

    fn interrupt(&self, name: &str, st: &mut ProjectState, i: usize) {
        st.rec.runs[i].status = RunStatus::Interrupting;
        self.save(name, st);
        self.broadcast_run(name, &st.rec.runs[i]);
        // If the process hasn't started yet, drive checks the status after spawn.
        if let Some(pgid) = st.pgid {
            self.kill_group(name, pgid);
        }
    }

    /// Stop without queuing a replacement. Check the confirmed id under the
    /// same lock so an old dialog cannot stop a newer turn.
    pub fn stop_run(&self, name: &str, expected: Option<&str>) -> bool {
        let mut map = self.lock();
        let Some(st) = map.get_mut(name) else { return false };
        let Some(i) = st.rec.runs.iter().rposition(|r| r.status.is_active()) else {
            return false;
        };
        let run = &st.rec.runs[i];
        if run.status == RunStatus::Interrupting || expected.is_some_and(|id| id != run.id) {
            return false;
        }
        self.interrupt(name, st, i);
        true
    }

    pub(crate) fn busy_for_setup(&self) -> bool {
        self.lock().values().any(|s| {
            s.rec.runs.iter().any(|r| r.status.is_active())
                || s.rec.publications.iter().any(|p| p.status.is_active())
        })
    }

    pub(crate) fn reconnect(&self) {
        let _ = self.inner.tx.send(json!({"type": "reconnect"}));
    }

    pub fn active_projects(&self) -> Vec<String> {
        self.lock()
            .iter()
            .filter(|(_, st)| st.rec.runs.iter().any(|r| r.status.is_active()))
            .map(|(name, _)| name.clone())
            .collect()
    }

    pub fn active_run(&self, name: &str) -> Option<Run> {
        let mut map = self.lock();
        self.state(&mut map, name)
            .rec
            .runs
            .iter()
            .rev()
            .find(|r| r.status.is_active())
            .cloned()
    }

    pub fn set_final(&self, name: &str, version: &str) -> Result<(), CreationError> {
        let p = self.project(name)?;
        if !index::versions(&p.dir).iter().any(|v| v.version == version) {
            return Err(CreationError::NotFound);
        }
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        st.rec.final_version = Some(version.to_string());
        self.inner
            .store
            .save(name, &st.rec)
            .map_err(|e| CreationError::Io(e.to_string()))
    }

    /// Replace the project's tags: trimmed, blanks and repeats dropped.
    pub fn set_tags(&self, name: &str, tags: &[String]) -> Result<(), CreationError> {
        self.project(name)?;
        let mut clean: Vec<String> = Vec::new();
        for t in tags.iter().map(|t| t.trim()) {
            if !t.is_empty() && !clean.iter().any(|c| c == t) {
                clean.push(t.to_string());
            }
        }
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        st.rec.tags = clean;
        self.inner
            .store
            .save(name, &st.rec)
            .map_err(|e| CreationError::Io(e.to_string()))
    }

    /// Add one tag unless the project has it already.
    pub fn add_tag(&self, name: &str, tag: &str) -> Result<(), CreationError> {
        let mut tags = self.record(name).tags;
        if tags.iter().any(|t| t == tag.trim()) {
            return Ok(());
        }
        tags.push(tag.to_string());
        self.set_tags(name, &tags)
    }

    pub fn forget(&self, name: &str) -> Result<(), CreationError> {
        let mut map = self.lock();
        {
            let st = self.state(&mut map, name);
            if st.publishing() {
                return Err(CreationError::Publishing);
            }
            if st.rec.publications.iter().any(|p| p.status.is_active()) {
                return Err(CreationError::Busy);
            }
        }
        if self
            .state(&mut map, name)
            .rec
            .runs
            .iter()
            .any(|r| r.status.is_active())
        {
            return Err(CreationError::Busy);
        }
        map.remove(name);
        self.inner.store.forget(name);
        Ok(())
    }

    /// Kill every running bp now: amux is going away.
    pub fn shutdown(&self) {
        if self.is_demo() {
            return;
        }
        for st in self.lock().values() {
            let posts = st.rec.publications.iter().filter_map(|p| p.pgid);
            for pgid in st.pgid.into_iter().chain(posts) {
                unsafe { libc::killpg(pgid, libc::SIGKILL) };
            }
        }
    }

    #[cfg(test)]
    fn pgid(&self, name: &str) -> Option<i32> {
        self.lock().get(name).and_then(|s| s.pgid)
    }

    pub(super) fn kill_group(&self, name: &str, pgid: i32) {
        unsafe { libc::killpg(pgid, libc::SIGTERM) };
        let me = self.clone();
        let name = name.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(INTERRUPT_GRACE).await;
            if me.lock().get(&name).and_then(|s| s.pgid) == Some(pgid) {
                unsafe { libc::killpg(pgid, libc::SIGKILL) };
            }
        });
    }

    fn eta(rec: &ProjectRecord) -> u64 {
        let recent: Vec<f64> = rec
            .runs
            .iter()
            .rev()
            .filter(|r| r.status == RunStatus::Done)
            .filter_map(|r| secs_between(&r.started_at, r.ended_at.as_deref()?))
            .take(5)
            .collect();
        if recent.is_empty() {
            DEFAULT_ETA_SECS
        } else {
            (recent.iter().sum::<f64>() / recent.len() as f64).round() as u64
        }
    }

    /// Record `run` as the project's active run and launch its bp.
    fn start(&self, name: &str, p: &ProjectRef, st: &mut ProjectState, mut run: Run) {
        if st.rec.model.is_none() {
            let selected = self.inner.cfg.agent;
            // Older, unpinned sessions belong to the legacy runner.
            if selected.is_some_and(|a| a != Agent::Bp) {
                st.rec.session = None;
            }
            st.rec.model = selected.map(Agent::id);
        }
        let latest = index::versions(&p.dir).pop();
        run.base_version = latest.as_ref().map(|v| v.version.clone());
        run.base_duration = latest.and_then(|v| v.duration);
        run.eta_seconds = Some(Self::eta(&st.rec));
        let run_id = run.id.clone();
        st.rec.runs.push(run.clone());
        self.save(name, st);
        self.broadcast_run(name, &run);
        let me = self.clone();
        let name = name.to_string();
        let p = p.clone();
        let before = build_entries(&p);
        let resume = st.rec.session.clone();
        let model = st.rec.model.clone();
        tokio::spawn(async move {
            me.drive(name, p, run_id, before, resume, model, run.prompt)
                .await
        });
    }

    async fn drive(
        self,
        name: String,
        p: ProjectRef,
        run_id: String,
        before: HashSet<String>,
        resume: Option<String>,
        model: Option<String>,
        prompt: String,
    ) {
        let cfg = &self.inner.cfg;
        let (agent, mut cmd) = self.production_command(model.as_deref(), &prompt, resume.as_deref());
        // Footage downloads (yt-dlp, ffmpeg, bun/node fetch) follow these;
        // node only with NODE_USE_ENV_PROXY.
        if let Some(proxy) = &cfg.proxy {
            for k in ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] {
                cmd.env(k, proxy);
            }
            let skip = ["localhost", "127.0.0.1", "::1"]
                .into_iter()
                .chain(cfg.no_proxy.iter().map(String::as_str))
                .collect::<Vec<_>>()
                .join(",");
            for k in ["no_proxy", "NO_PROXY"] {
                cmd.env(k, &skip);
            }
            cmd.env("NODE_USE_ENV_PROXY", "1");
        }
        cmd.current_dir(&cfg.root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let mut drive = Drive {
            stages: 0,
            saw_stage: false,
            ended: false,
            error: None,
            last_sent: Instant::now(),
        };
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                drive.error = Some(format!("没能启动 {}：{e}", agent.label()));
                self.finish(
                    &name,
                    &p,
                    &run_id,
                    &before,
                    false,
                    false,
                    String::new(),
                    drive,
                );
                return;
            }
        };
        {
            let mut map = self.lock();
            let st = self.state(&mut map, &name);
            st.pgid = child.id().map(|id| id as i32);
            let pgid = st.pgid;
            if let Some(run) = st.rec.runs.iter_mut().find(|r| r.id == run_id) {
                run.pgid = pgid;
            }
            self.save(&name, st);
            let interrupted = st
                .rec
                .runs
                .iter()
                .any(|r| r.id == run_id && r.status == RunStatus::Interrupting);
            if let (true, Some(pgid)) = (interrupted, st.pgid) {
                self.kill_group(&name, pgid);
            }
        }
        let mut stderr = child.stderr.take().expect("piped stderr");
        let stderr_task = tokio::spawn(async move {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s).await;
            s
        });
        let mut lines = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
        let mut parser = RunParser::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let updates = parser.feed(&line);
            if !updates.is_empty() {
                self.apply(&name, &run_id, updates, &mut drive);
            }
        }
        let success = child.wait().await.map(|s| s.success()).unwrap_or(false);
        let stderr = stderr_task.await.unwrap_or_default();
        if matches!(agent, Agent::Claude | Agent::Codex) && (!success || !drive.ended) && drive.error.is_none() {
            drive.error = Some(format!("{} 未完成制作，请检查登录和命令权限后重试", agent.label()));
        }
        self.finish(
            &name,
            &p,
            &run_id,
            &before,
            resume.is_some(),
            success,
            stderr,
            drive,
        );
    }

    fn apply(&self, name: &str, run_id: &str, updates: Vec<Update>, d: &mut Drive) {
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        let mut session = None;
        let Some(run) = st.rec.runs.iter_mut().find(|r| r.id == run_id) else {
            return;
        };
        let before = run.status;
        for u in updates {
            match u {
                Update::Session(s) => session = Some(s),
                Update::AckDelta(delta) => {
                    if matches!(run.status, RunStatus::Starting | RunStatus::Acking) {
                        run.status = RunStatus::Acking;
                    }
                    run.ack.push_str(&delta);
                    let _ = self.inner.tx.send(
                        json!({"type": "ack", "project": name, "runId": run_id, "delta": delta}),
                    );
                }
                Update::AckDone => {
                    set_status(run, RunStatus::Working);
                    run.progress = run.progress.max(0.08);
                }
                Update::Stage(s) => {
                    d.saw_stage = true;
                    apply_stage(run, s, d);
                }
                // Guessed stages only until the agent names its own.
                Update::ToolStage(s) if !d.saw_stage => apply_stage(run, s, d),
                Update::ToolStage(_) => {}
                Update::Change(c) => run.changes.push(c),
                Update::Busy => {
                    if matches!(run.status, RunStatus::Starting | RunStatus::Acking) {
                        set_status(run, RunStatus::Working);
                        run.progress = run.progress.max(0.08);
                    }
                }
                Update::Reply(r) => {
                    if run.status == RunStatus::Starting {
                        set_status(run, RunStatus::Working);
                    }
                    run.reply = r;
                }
                Update::Error(e) => d.error = Some(e),
                Update::End => d.ended = true,
            }
        }
        let changed = run.status != before;
        let snapshot = run.clone();
        if let Some(s) = session {
            st.rec.session = Some(s);
        }
        if changed || d.last_sent.elapsed() >= BROADCAST_EVERY {
            d.last_sent = Instant::now();
            self.save(name, st);
            self.broadcast_run(name, &snapshot);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn finish(
        &self,
        name: &str,
        p: &ProjectRef,
        run_id: &str,
        before: &HashSet<String>,
        resumed: bool,
        success: bool,
        stderr: String,
        d: Drive,
    ) {
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        // bp is gone, but renderers it started may not be (they can ignore
        // SIGTERM or outlive it): the group is ours, take it all down.
        if let Some(pgid) = st.pgid.take() {
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
        let Some(i) = st.rec.runs.iter().position(|r| r.id == run_id) else {
            return;
        };
        st.rec.runs[i].pgid = None;
        let now = crate::serve::server::now_iso();

        if st.rec.runs[i].status == RunStatus::Interrupting {
            remove_partial_builds(p, before);
            let old = &mut st.rec.runs[i];
            old.ended_at = Some(now);
            if st.pending.is_empty() {
                old.status = RunStatus::Interrupted;
                old.retryable = true;
                self.save(name, st);
                self.broadcast_run(name, &st.rec.runs[i]);
                return;
            }
            old.status = RunStatus::Superseded;
            let old = old.clone();
            self.broadcast_run(name, &old);
            let pending = std::mem::take(&mut st.pending);
            let id = st.merged_id.take().unwrap_or_else(new_id);
            let mut texts = old.request_texts.clone();
            let mut quotes = old.quotes.clone();
            let mut shown = Vec::new();
            for (t, q) in pending {
                texts.push(t.clone());
                shown.push(t);
                push_quotes(&mut quotes, q);
            }
            // A project still being made stays a create; the original
            // request is already in its brief.
            let mut run = Run::new(id, old.kind, shown.join("\n"), quotes.clone());
            run.merged_from = vec![old.id.clone()];
            run.prompt = match old.kind {
                RunKind::Create => {
                    prompt::create_prompt(p, &self.inner.cfg.root, &quotes, &texts[1..], true)
                }
                RunKind::Feedback => {
                    prompt::feedback_prompt(p, &self.inner.cfg.root, &texts, &quotes, true)
                }
            };
            run.request_texts = texts;
            self.start(name, p, st, run);
            return;
        }

        if resumed && !success && LOST_SESSION.iter().any(|s| stderr.contains(s)) {
            st.rec.session = None;
            let old = st.rec.runs.remove(i);
            let mut run = Run::new(old.id, old.kind, old.text, old.quotes);
            run.origin = old.origin;
            run.prompt = old.prompt;
            run.request_texts = old.request_texts;
            run.merged_from = old.merged_from;
            self.start(name, p, st, run);
            return;
        }

        let latest = index::versions(&p.dir).pop();
        let run = &mut st.rec.runs[i];
        if d.error.is_some() || (!success && !d.ended) {
            run.status = RunStatus::Failed;
            run.error = Some(
                d.error
                    .filter(|e| has_cjk(e))
                    .unwrap_or_else(|| "渲染出错了".into()),
            );
            run.retryable = true;
        } else if let Some(v) = latest.filter(|v| Some(&v.version) != run.base_version.as_ref()) {
            run.status = RunStatus::Done;
            run.duration_delta = v.duration.zip(run.base_duration).map(|(a, b)| a - b);
            run.version = Some(v.version);
            run.progress = 1.0;
        } else {
            run.status = RunStatus::Replied;
        }
        run.ended_at = Some(now);
        let run = run.clone();
        self.save(name, st);
        self.broadcast_run(name, &run);
        drop(map);
        if let Some(body) = notification_body(&run) {
            (self.inner.notifier)(&index::title(&p.dir), &body, name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CreationConfig;
    use crate::serve::creation::model::{RunKind, RunStatus};
    use crate::serve::creation::store::Store;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    /// A fake bp whose N-th invocation acts out `modes[N]` (the last one repeats).
    /// Every invocation's argv is appended to `<dir>/argv.txt`.
    fn fake_bp(dir: &Path, modes: &[&str]) -> String {
        let script = dir.join("bp.sh");
        let modes = modes.join(" ");
        let body = format!(
            r#"#!/bin/sh
D="{d}"
printf '%s\n' "$@" >> "$D/argv.txt"; echo --- >> "$D/argv.txt"
echo "$BP_CONFIG_DIR" >> "$D/env.txt"
echo "$http_proxy|$https_proxy|$HTTP_PROXY|$HTTPS_PROXY|$no_proxy|$NODE_USE_ENV_PROXY" >> "$D/proxy.txt"
cwd=""; resume=""
while [ $# -gt 0 ]; do
  case "$1" in --cwd) cwd="$2"; shift;; --resume) resume="$2"; shift;; esac; shift
done
n=$(cat "$D/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$D/count"
set -- {modes}
i=1; mode="$1"; for m in "$@"; do [ $i -le $n ] && mode="$m"; i=$((i+1)); done
B="$cwd/projects/demo/x/builds"
say() {{ printf '%s\n' "$1"; }}
case "$mode" in
lostsession)
  if [ -n "$resume" ]; then echo "no session matching $resume" >&2; exit 1; fi
  mode=ok;;
esac
say '{{"type":"session_info","session_id":"S1"}}'
case "$mode" in
ok)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好，我会提速\n"}}}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@stage 调整节奏\n@@change 02 段提速 15%\n@@change logo 停 2.5 秒\n做完了。"}}}}'
  mkdir -p "$B/v002"; printf '{{"created":"c2","duration":7.0}}' > "$B/v002/manifest.json"
  say '{{"type":"agent_end"}}';;
reply)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 我看一下\n这版 8.8 秒。"}}}}'
  say '{{"type":"agent_end"}}';;
stubborn)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 慢慢来\n@@stage 渲染画面\n"}}}}'
  (trap '' TERM; exec sleep 60 >/dev/null 2>&1) &
  echo $! > "$D/child.pid"
  sleep 30
  say '{{"type":"agent_end"}}';;
nomarkers)
  say '{{"type":"tool_execution_start","name":"bash","args":{{"command":"cat brief.md"}}}}'
  sleep 1
  say '{{"type":"message_update","delta":{{"kind":"text","text":"这版 8.8 秒。"}}}}'
  sleep 1
  say '{{"type":"agent_end"}}';;
slow)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 慢慢来\n@@stage 渲染画面\n"}}}}'
  mkdir -p "$B/v003"
  sleep 30
  say '{{"type":"agent_end"}}';;
fail)
  say '{{"type":"error","message":"渲染脚本崩了"}}'
  exit 1;;
draft)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@draft {{\"title\":\"十个技巧\",\"desc\":\"第一段\\n#微信\"}}\n"}}}}'
  say '{{"type":"agent_end"}}';;
posted)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"发好了\n@@published n9\n"}}}}'
  say '{{"type":"agent_end"}}';;
chdraft)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@draft {{\"title\":\"手相到底准不准\",\"desc\":\"掌纹是折痕\\n#手相\"}}\n"}}}}'
  say '{{"type":"agent_end"}}';;
bldraft)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@draft {{\"title\":\"手相到底准不准\",\"desc\":\"掌纹是折痕\",\"tags\":[\"手相\",\" 科普 \"]}}\n"}}}}'
  say '{{"type":"agent_end"}}';;
ytdraft)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@draft {{\"title\":\"Is palm reading real?\",\"desc\":\"Palm lines are creases.\\n\\n#palmreading\",\"tags\":[\"palm reading\",\" #palmistry \"]}}\n"}}}}'
  say '{{"type":"agent_end"}}';;
chposterror)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__channels_publish","args":{{}}}}'
  say '{{"type":"tool_execution_end","id":"t1","name":"shushu__channels_publish","output":"账号已失效","is_error":true}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 账号已失效\n"}}}}'
  say '{{"type":"agent_end"}}';;
postfail)
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 账号已失效\n"}}}}'
  say '{{"type":"agent_end"}}';;
crash)
  exit 1;;
postslow)
  sleep 30
  say '{{"type":"agent_end"}}';;
posthang)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__xhs_publish_note","args":{{}}}}'
  sleep 30
  say '{{"type":"agent_end"}}';;
posttimeout)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__xhs_publish_note","args":{{}}}}'
  say '{{"type":"tool_execution_end","id":"t1","name":"shushu__xhs_publish_note","output":"tools/call timed out","is_error":true}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 调用超时\n"}}}}'
  say '{{"type":"agent_end"}}';;
posterror)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__xhs_publish_note","args":{{}}}}'
  say '{{"type":"tool_execution_end","id":"t1","name":"shushu__xhs_publish_note","output":"账号已失效","is_error":true}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 账号已失效\n"}}}}'
  say '{{"type":"agent_end"}}';;
postnoend)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__xhs_publish_note","args":{{}}}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 不知道\n"}}}}'
  say '{{"type":"agent_end"}}';;
esac
"#,
            d = dir.display(),
        );
        fs::write(&script, body).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    /// agy's print mode: argv to agy-argv.txt, then per run (in order) `ok`
    /// (a new version, conversation C1) or `lost` (the conversation asked
    /// for is gone).
    fn fake_agy(dir: &Path, modes: &[&str]) -> String {
        let script = dir.join("agy.sh");
        let body = format!(
            r#"#!/bin/sh
D="{d}"
printf '%s\n' "$@" >> "$D/agy-argv.txt"; echo --- >> "$D/agy-argv.txt"
conv=""
while [ $# -gt 0 ]; do case "$1" in --conversation) conv="$2"; shift;; esac; shift; done
n=$(cat "$D/agy-count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$D/agy-count"
set -- {modes}
i=1; mode="$1"; for m in "$@"; do [ $i -le $n ] && mode="$m"; i=$((i+1)); done
if [ "$mode" = lost ] && [ -n "$conv" ]; then
  echo "error: conversation \"$conv\" not found" >&2
  echo '{{"event":"result","result":{{"status":"ERROR","error":"conversation not found"}}}}'
  exit 1
fi
say() {{ printf '%s\n' "$1"; }}
say '{{"event":"init","conversation_id":"C1","init":{{}}}}'
say '{{"event":"step_update","step_update":{{"step_index":1,"step_type":"agent_response","state":"DONE","text_delta":"@@ack 好，我来改\n"}}}}'
mkdir -p "$PWD/projects/demo/x/builds/v002"; printf '{{"created":"c2","duration":7.0}}' > "$PWD/projects/demo/x/builds/v002/manifest.json"
say '{{"event":"step_update","step_update":{{"step_index":2,"step_type":"agent_response","state":"DONE","text_delta":"@@change 02 段提速\n做完了。\n"}}}}'
say '{{"event":"result","result":{{"status":"SUCCESS","response":"做完了。"}}}}'
"#,
            d = dir.display(),
            modes = modes.join(" "),
        );
        fs::write(&script, body).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    fn agy_fixture(modes: &[&str]) -> Fixture {
        let fx = fixture_cfg(&["ok"], noop_notifier(), |c| {
            c.models = vec!["agy/gemini-x".into()];
        });
        // The script needs the fixture's own directory.
        let agy = fake_agy(&fx.dir, modes);
        let mut cfg = fx.mgr.inner.cfg.clone();
        cfg.agy = agy;
        let (tx, rx) = broadcast::channel(1024);
        let mgr = RunManager::new(
            cfg,
            Store::open(fx.dir.join("store")),
            tx,
            noop_notifier(),
            false,
        );
        mgr.set_model("x", "agy/gemini-x").unwrap();
        Fixture { mgr, rx, ..fx }
    }

    #[tokio::test]
    async fn a_project_on_an_agy_model_is_made_by_agy() {
        let fx = agy_fixture(&["ok", "ok"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "done", |r| last(r).status == RunStatus::Done).await;
        assert_eq!(last(&rec).version.as_deref(), Some("v002"));
        assert_eq!(last(&rec).changes, ["02 段提速"]);
        assert_eq!(rec.session.as_deref(), Some("C1"));
        let argv = fs::read_to_string(fx.dir.join("agy-argv.txt")).unwrap();
        for a in [
            "-p\n",
            "--output-format\nstream-json\n",
            "--model\ngemini-x\n",
            "--dangerously-skip-permissions\n",
        ] {
            assert!(argv.contains(a), "{a} in {argv}");
        }
        assert!(!fx.dir.join("argv.txt").exists(), "bp is not run");
        // The next round goes on in the same conversation.
        fx.mgr
            .submit("x", RunKind::Feedback, "再改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "second", |r| {
            r.runs.len() == 2 && last(r).status != RunStatus::Starting && last(r).ended_at.is_some()
        })
        .await;
        let argv = fs::read_to_string(fx.dir.join("agy-argv.txt")).unwrap();
        assert!(argv.contains("--conversation\nC1\n"), "{argv}");
    }

    #[tokio::test]
    async fn a_lost_agy_conversation_starts_a_new_one() {
        let fx = agy_fixture(&["ok", "lost", "ok"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "first", |r| last(r).status == RunStatus::Done).await;
        fx.mgr
            .submit("x", RunKind::Feedback, "再改".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "rerun", |r| {
            r.runs.len() == 2 && last(r).ended_at.is_some()
        })
        .await;
        assert_ne!(last(&rec).status, RunStatus::Failed, "{:?}", last(&rec));
        assert_eq!(
            fs::read_to_string(fx.dir.join("agy-count")).unwrap().trim(),
            "3"
        );
    }

    struct Fixture {
        _tmp: tempfile::TempDir,
        dir: std::path::PathBuf,
        mgr: RunManager,
        rx: broadcast::Receiver<serde_json::Value>,
    }

    fn fixture(modes: &[&str]) -> Fixture {
        fixture_with(modes, noop_notifier())
    }

    fn fixture_with(modes: &[&str], notifier: Notifier) -> Fixture {
        fixture_cfg(modes, notifier, |_| {})
    }

    fn fixture_cfg(
        modes: &[&str],
        notifier: Notifier,
        tweak: impl FnOnce(&mut CreationConfig),
    ) -> Fixture {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        let root = dir.join("video");
        let v1 = root.join("projects/demo/x/builds/v001");
        fs::create_dir_all(&v1).unwrap();
        fs::write(
            v1.join("manifest.json"),
            r#"{"created":"c1","duration":8.8}"#,
        )
        .unwrap();
        let cfg = CreationConfig {
            root,
            bp: fake_bp(&dir, modes),
            model: "provider/test-model".into(),
            models: Vec::new(),
            shushu_url: String::new(),
            shushu_token: None,
            proxy: None,
            no_proxy: Vec::new(),
            agy: "agy".into(),
            codex: None,
            agent: None,
            claude: None,
        };
        let mut cfg = cfg;
        tweak(&mut cfg);
        let (tx, rx) = broadcast::channel(1024);
        let mgr = RunManager::new(cfg, Store::open(dir.join("store")), tx, notifier, false);
        Fixture {
            _tmp: tmp,
            dir,
            mgr,
            rx,
        }
    }

    async fn wait_for(
        mgr: &RunManager,
        what: &str,
        f: impl Fn(&ProjectRecord) -> bool,
    ) -> ProjectRecord {
        for _ in 0..200 {
            let rec = mgr.record("x");
            if f(&rec) {
                return rec;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timed out waiting for {what}: {:#?}", mgr.record("x").runs);
    }

    fn last(rec: &ProjectRecord) -> &Run {
        rec.runs.last().unwrap()
    }

    #[tokio::test]
    async fn production_agents_stream_resume_fail_and_stop_in_the_same_project() {
        for agent in [Agent::Claude, Agent::Codex] {
            let dir = tempfile::tempdir().unwrap();
            let cli = dir.path().join(agent.name());
            fs::write(&cli, r#"#!/bin/sh
set -eu
printf '%s\n' "$@" >> argv
case "$*" in
  *fail-turn*)
    if [ "$1" = exec ]; then printf '%s\n' '{"type":"turn.failed"}'
    else printf '%s\n' '{"type":"result","is_error":true}'; fi
    exit 0;;
esac
if [ "$1" = exec ]; then
  printf '%s\n' '{"type":"thread.started","thread_id":"thread-one"}'
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"@@ack 来了\n@@stage 画分镜"}}'
  printf '%s\n' '{"type":"item.started","item":{"type":"command_execution","command":"./build x"}}'
else
  printf '%s\n' '{"type":"system","subtype":"init","session_id":"thread-one"}'
  printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"@@ack 来了\n@@stage 画分镜"},{"type":"tool_use","name":"Write","input":{}}]}}'
fi
case "$*" in *stop-turn*) sleep 60;; esac
if [ -e projects/demo/x/builds/v002 ]; then v=v003; else v=v002; fi
mkdir -p projects/demo/x/builds/$v
printf '%s\n' '{"duration":7}' > projects/demo/x/builds/$v/manifest.json
if [ "$1" = exec ]; then
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"@@change 改了蓝天\n完成"}}'
  printf '%s\n' '{"type":"turn.completed"}'
else
  printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"@@change 改了蓝天\n完成"}]}}'
  printf '%s\n' '{"type":"result","is_error":false,"result":"@@change 改了蓝天\n完成"}'
fi
"#).unwrap();
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
            let fx = fixture_cfg(&["fail"], noop_notifier(), |c| {
                c.agent = Some(Agent::Claude);
                c.claude = Some(cli.display().to_string());
                c.codex = c.claude.clone();
            });
            let mgr = &fx.mgr;
            let id = if agent == Agent::Claude { "" } else { "agent:codex" };
            mgr.set_model("x", id).unwrap();
            for version in ["v002", "v003"] {
                mgr.submit("x", RunKind::Feedback, "继续".into(), vec![]).await.unwrap();
                let rec = wait_for(mgr, version, |r| last(r).status == RunStatus::Done).await;
                assert_eq!(rec.model, Some(agent.id()));
                assert_eq!(rec.session.as_deref(), Some("thread-one"));
                assert_eq!(last(&rec).version.as_deref(), Some(version));
                assert_eq!(last(&rec).changes, ["改了蓝天"]);
                assert_eq!(last(&rec).ack, "来了");
                assert_eq!(last(&rec).stage.as_deref(), Some("画分镜"));
                assert_eq!(last(&rec).reply, "完成");
            }
            let args = fs::read_to_string(mgr.root().join("argv")).unwrap();
            assert_eq!(args.matches("thread-one").count(), 1);
            if agent == Agent::Codex {
                assert!(args.contains("resume\nthread-one\n--json"));
            } else {
                assert!(args.contains("--resume\nthread-one"));
                assert!(args.contains("--output-format\nstream-json\n--verbose"));
            }
            mgr.submit("x", RunKind::Feedback, "fail-turn".into(), vec![]).await.unwrap();
            let rec = wait_for(mgr, "failed", |r| last(r).status == RunStatus::Failed).await;
            assert!(last(&rec).retryable);
            let run = mgr.submit("x", RunKind::Feedback, "stop-turn".into(), vec![]).await.unwrap();
            wait_for(mgr, "working", |r| last(r).status == RunStatus::Working).await;
            assert!(mgr.stop_run("x", Some(&run.run_id)));
            wait_for(mgr, "stopped", |r| last(r).status == RunStatus::Interrupted).await;
        }
    }

    #[tokio::test]
    async fn ok_run_reaches_done_with_version_and_changes() {
        let mut fx = fixture(&["ok"]);
        let r = fx
            .mgr
            .submit("x", RunKind::Feedback, "改快一点".into(), vec![])
            .await
            .unwrap();
        assert!(r.interrupted.is_none());
        let rec = wait_for(&fx.mgr, "done", |r| last(r).status == RunStatus::Done).await;
        let run = last(&rec);
        assert_eq!(run.id, r.run_id);
        assert_eq!(run.ack, "好，我会提速");
        assert_eq!(run.stage.as_deref(), Some("调整节奏"));
        assert_eq!(run.changes, ["02 段提速 15%", "logo 停 2.5 秒"]);
        assert_eq!(run.reply, "做完了。");
        assert_eq!(run.version.as_deref(), Some("v002"));
        assert!((run.duration_delta.unwrap() + 1.8).abs() < 1e-9);
        assert_eq!(run.progress, 1.0);
        assert!(run.ended_at.is_some());
        assert_eq!(rec.session.as_deref(), Some("S1"));
        // The phone saw the restatement stream and the final state.
        let mut saw_ack = false;
        let mut saw_done = false;
        while let Ok(m) = fx.rx.try_recv() {
            saw_ack |= m["type"] == "ack";
            saw_done |= m["type"] == "run" && m["run"]["status"] == "done";
            assert!(m["run"].get("prompt").is_none());
        }
        assert!(saw_ack && saw_done);
    }

    #[tokio::test]
    async fn reply_run_reaches_replied() {
        let fx = fixture(&["reply"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "这版多长".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "replied", |r| last(r).status == RunStatus::Replied).await;
        assert_eq!(last(&rec).reply, "这版 8.8 秒。");
        assert!(last(&rec).version.is_none());
    }

    #[tokio::test]
    async fn message_during_run_interrupts_and_merges() {
        let fx = fixture(&["slow"]);
        let a = fx
            .mgr
            .submit("x", RunKind::Feedback, "节奏加快".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        let b = fx
            .mgr
            .submit("x", RunKind::Feedback, "不对，结尾不用改".into(), vec![])
            .await
            .unwrap();
        assert_eq!(b.interrupted.as_deref(), Some(a.run_id.as_str()));
        let rec = wait_for(&fx.mgr, "merged run", |r| {
            r.runs.len() == 2
                && r.runs[1].status.is_active()
                && r.runs[0].status == RunStatus::Superseded
        })
        .await;
        let merged = &rec.runs[1];
        assert_eq!(merged.id, b.run_id);
        assert_eq!(merged.merged_from, [a.run_id.clone()]);
        assert_eq!(merged.text, "不对，结尾不用改");
        assert!(merged.prompt.contains("上一轮被打断"));
        assert!(merged.prompt.contains("① 节奏加快"));
        assert!(merged.prompt.contains("② 不对，结尾不用改"));
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn two_messages_during_interrupt_merge_into_one_run() {
        let fx = fixture(&["slow", "reply"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "A".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        let b = fx
            .mgr
            .submit("x", RunKind::Feedback, "B".into(), vec![])
            .await
            .unwrap();
        let c = fx
            .mgr
            .submit("x", RunKind::Feedback, "C".into(), vec![])
            .await
            .unwrap();
        assert_eq!(b.run_id, c.run_id);
        let rec = wait_for(&fx.mgr, "replied", |r| {
            r.runs.len() == 2 && r.runs[1].status == RunStatus::Replied
        })
        .await;
        assert_eq!(rec.runs[1].request_texts, ["A", "B", "C"]);
        assert_eq!(rec.runs[1].text, "B\nC");
    }

    #[tokio::test]
    async fn interrupt_removes_partial_build_dir() {
        let fx = fixture(&["slow", "reply"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "A".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        let partial = fx.mgr.inner.cfg.root.join("projects/demo/x/builds/v003");
        // The fake makes the directory just after it reports its stage.
        for _ in 0..100 {
            if partial.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(partial.exists());
        fx.mgr
            .submit("x", RunKind::Feedback, "B".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| {
            r.runs.len() == 2 && r.runs[1].status == RunStatus::Replied
        })
        .await;
        assert!(!partial.exists());
        assert!(fx
            .mgr
            .inner
            .cfg
            .root
            .join("projects/demo/x/builds/v001")
            .exists());
    }

    #[tokio::test]
    async fn lost_session_reruns_fresh() {
        let fx = fixture(&["ok", "lostsession"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "一".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "first done", |r| last(r).status == RunStatus::Done).await;
        fs::remove_dir_all(fx.mgr.inner.cfg.root.join("projects/demo/x/builds/v002")).unwrap();
        let second = fx
            .mgr
            .submit("x", RunKind::Feedback, "二".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "second done", |r| {
            r.runs.len() == 2 && last(r).status == RunStatus::Done
        })
        .await;
        assert_eq!(last(&rec).id, second.run_id);
        let argv = fs::read_to_string(fx.dir.join("argv.txt")).unwrap();
        let calls: Vec<&str> = argv.split("---\n").filter(|c| !c.is_empty()).collect();
        assert_eq!(calls.len(), 3, "{argv}");
        assert!(calls[1].contains("--resume\nS1\n"));
        assert!(!calls[2].contains("--resume"));
    }

    #[tokio::test]
    async fn failed_run_is_retryable_once() {
        let fx = fixture(&["fail", "reply"]);
        let a = fx
            .mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "failed", |r| last(r).status == RunStatus::Failed).await;
        assert!(last(&rec).retryable);
        assert_eq!(last(&rec).error.as_deref(), Some("渲染脚本崩了"));
        let retried = fx.mgr.retry("x", &a.run_id).await.unwrap();
        assert_ne!(retried, a.run_id);
        let rec = wait_for(&fx.mgr, "retry replied", |r| {
            r.runs.len() == 2 && last(r).status == RunStatus::Replied
        })
        .await;
        assert!(!rec.runs[0].retryable);
        assert!(rec.runs[1].prompt.starts_with("（上一轮没做完"));
        assert!(matches!(
            fx.mgr.retry("x", &a.run_id).await,
            Err(CreationError::NotRetryable)
        ));
    }

    #[tokio::test]
    async fn shutdown_kills_children() {
        let fx = fixture(&["slow"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "A".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        let pgid = fx.mgr.pgid("x").expect("running process group");
        fx.mgr.shutdown();
        for _ in 0..20 {
            if unsafe { libc::killpg(pgid, 0) } != 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("process group {pgid} still alive");
    }

    #[tokio::test]
    async fn spawn_passes_model_flag() {
        let fx = fixture(&["reply"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| last(r).status == RunStatus::Replied).await;
        let argv = fs::read_to_string(fx.dir.join("argv.txt")).unwrap();
        assert!(argv.contains("--model\nprovider/test-model\n"), "{argv}");
        assert!(argv.contains("--json\n"));
        assert!(argv.contains(&format!("--cwd\n{}\n", fx.mgr.inner.cfg.root.display())));
    }

    #[tokio::test]
    async fn unset_model_leaves_the_choice_to_bp() {
        let fx = fixture_cfg(&["reply"], noop_notifier(), |c| c.model.clear());
        assert_eq!(fx.mgr.models()[0].1, "跟随 bp 配置");
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| last(r).status == RunStatus::Replied).await;
        let argv = fs::read_to_string(fx.dir.join("argv.txt")).unwrap();
        assert!(!argv.lines().any(|arg| arg == "--model"), "{argv}");
    }

    #[tokio::test]
    async fn a_run_downloads_through_the_configured_proxy() {
        let fx = fixture_cfg(&["reply"], noop_notifier(), |c| {
            c.proxy = Some("http://127.0.0.1:7899".into());
            c.no_proxy = vec!["opencode.ai".into(), "iotex.me".into()];
        });
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| last(r).status == RunStatus::Replied).await;
        let p = "http://127.0.0.1:7899";
        assert_eq!(
            fs::read_to_string(fx.dir.join("proxy.txt")).unwrap().trim(),
            format!("{p}|{p}|{p}|{p}|localhost,127.0.0.1,::1,opencode.ai,iotex.me|1")
        );
    }

    #[tokio::test]
    async fn notifies_on_done_not_on_superseded() {
        let seen: Arc<Mutex<Vec<(String, String, String)>>> = Arc::default();
        let log = seen.clone();
        let notifier: Notifier = Arc::new(move |t: &str, b: &str, p: &str| {
            log.lock().unwrap().push((t.into(), b.into(), p.into()))
        });
        let fx = fixture_with(&["slow", "ok"], notifier);
        fx.mgr
            .submit("x", RunKind::Feedback, "A".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        fx.mgr
            .submit("x", RunKind::Feedback, "B".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "merged done", |r| {
            r.runs.len() == 2 && last(r).status == RunStatus::Done
        })
        .await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(
            *seen.lock().unwrap(),
            [("x".to_string(), "第 2 版好了".to_string(), "x".to_string())]
        );
    }

    #[test]
    fn notification_texts() {
        let mut run = Run::new("r".into(), RunKind::Feedback, "t".into(), vec![]);
        run.status = RunStatus::Done;
        run.version = Some("v012".into());
        assert_eq!(notification_body(&run).as_deref(), Some("第 12 版好了"));
        run.status = RunStatus::Failed;
        assert_eq!(
            notification_body(&run).as_deref(),
            Some("这一轮没做成，点开看看")
        );
        run.status = RunStatus::Replied;
        assert_eq!(notification_body(&run).as_deref(), Some("回复了你"));
        run.status = RunStatus::Superseded;
        assert_eq!(notification_body(&run), None);
    }

    fn alive(pid: i32) -> bool {
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[tokio::test]
    async fn interrupt_kills_the_whole_group_even_after_bp_exits() {
        let fx = fixture(&["stubborn", "reply"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "A".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        let pid_file = fx.dir.join("child.pid");
        for _ in 0..100 {
            if pid_file.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let child: i32 = fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(alive(child));
        fx.mgr
            .submit("x", RunKind::Feedback, "B".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "merged replied", |r| {
            r.runs.len() == 2 && last(r).status == RunStatus::Replied
        })
        .await;
        for _ in 0..40 {
            if !alive(child) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("bp's child {child} outlived the interrupted run");
    }

    #[tokio::test]
    async fn interrupted_create_stays_a_create() {
        let fx = fixture(&["slow"]);
        fx.mgr
            .submit("x", RunKind::Create, "做一个宣传片".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        fx.mgr
            .submit("x", RunKind::Feedback, "也要 30 秒".into(), vec![])
            .await
            .unwrap();
        let rec = wait_for(&fx.mgr, "merged", |r| {
            r.runs.len() == 2 && r.runs[1].status.is_active()
        })
        .await;
        let merged = &rec.runs[1];
        assert_eq!(merged.kind, RunKind::Create);
        assert!(merged.prompt.contains("视频生成步骤"), "{}", merged.prompt);
        assert!(merged.prompt.contains("上一轮被打断"));
        assert!(merged.prompt.contains("也要 30 秒"));
        assert!(!merged.prompt.contains("先把意见原话按顺序追加"));
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn no_markers_still_shows_working() {
        let mut fx = fixture(&["nomarkers"]);
        fx.mgr
            .submit("x", RunKind::Feedback, "看一下".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| last(r).status == RunStatus::Replied).await;
        let mut saw_working = false;
        while let Ok(m) = fx.rx.try_recv() {
            saw_working |= m["type"] == "run" && m["run"]["status"] == "working";
        }
        assert!(saw_working, "a turn without @@ lines never left 'starting'");
    }

    #[tokio::test]
    async fn restart_kills_a_bp_left_running() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let mut orphan = std::process::Command::new("sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .unwrap();
        let store = Store::open(tmp.path().join("store"));
        let mut rec = ProjectRecord::default();
        let mut run = Run::new("r1".into(), RunKind::Feedback, "a".into(), vec![]);
        run.status = RunStatus::Working;
        run.pgid = Some(orphan.id() as i32);
        rec.runs.push(run);
        store.save("x", &rec).unwrap();
        let cfg = CreationConfig {
            root: tmp.path().join("video"),
            bp: "bp".into(),
            model: "m".into(),
            models: Vec::new(),
            shushu_url: String::new(),
            shushu_token: None,
            proxy: None,
            no_proxy: Vec::new(),
            agy: "agy".into(),
            codex: None,
            agent: None,
            claude: None,
        };
        let (tx, _rx) = broadcast::channel(8);
        let _mgr = RunManager::new(cfg, store, tx, noop_notifier(), false);
        for _ in 0..40 {
            if orphan.try_wait().unwrap().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = orphan.kill();
        panic!("the orphaned bp survived the restart");
    }

    #[tokio::test]
    async fn unknown_project_is_not_found() {
        let fx = fixture(&["reply"]);
        assert!(matches!(
            fx.mgr
                .submit("nope", RunKind::Feedback, "x".into(), vec![])
                .await,
            Err(CreationError::NotFound)
        ));
    }

    #[tokio::test]
    async fn restart_recovers_and_lists_records() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().join("store"));
        let mut rec = ProjectRecord::default();
        let mut run = Run::new("r1".into(), RunKind::Feedback, "a".into(), vec![]);
        run.status = RunStatus::Working;
        rec.runs.push(run);
        store.save("x", &rec).unwrap();
        let cfg = CreationConfig {
            root: tmp.path().join("video"),
            bp: "bp".into(),
            model: "m".into(),
            models: Vec::new(),
            shushu_url: String::new(),
            shushu_token: None,
            proxy: None,
            no_proxy: Vec::new(),
            agy: "agy".into(),
            codex: None,
            agent: None,
            claude: None,
        };
        let (tx, _rx) = broadcast::channel(8);
        let mgr = RunManager::new(cfg, store.clone(), tx, noop_notifier(), false);
        assert_eq!(mgr.record("x").runs[0].status, RunStatus::Interrupted);
        assert_eq!(store.load("x").runs[0].status, RunStatus::Interrupted);
    }

    // ---- publishing ----

    use crate::serve::creation::model::{PubStatus, Publication};
    use crate::serve::creation::shushu::fake::{fake, text};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    /// The fake shushu's note list, changed by the test as it goes.
    type Notes = Arc<Mutex<Vec<serde_json::Value>>>;

    fn note(id: &str, title: &str) -> serde_json::Value {
        json!({"id": id, "title": title, "visibility": "public",
               "publishedAt": chrono::Utc::now().to_rfc3339(),
               "url": format!("https://www.xiaohongshu.com/explore/{id}")})
    }

    async fn publish_fixture(modes: &[&str]) -> (Fixture, Notes) {
        let notes: Notes = Arc::new(Mutex::new(Vec::new()));
        let seen = notes.clone();
        let (url, _) = fake(move |name, _| match name {
            "xhs_list_notes"
            | "channels_list_posts"
            | "douyin_list_videos"
            | "bilibili_list_posts"
            | "youtube_list_posts" => text(json!({"posts": seen.lock().unwrap().clone()})),
            _ => text(json!([])),
        })
        .await;
        let mut fx = fixture(modes);
        let mut cfg = fx.mgr.inner.cfg.clone();
        cfg.shushu_url = url;
        cfg.shushu_token = Some("t".into());
        let v1 = cfg.root.join("projects/demo/x/builds/v001");
        fs::write(v1.join("x.mp4"), b"mp4").unwrap();
        fs::write(cfg.root.join("projects/demo/x/brief.md"), "## 诉求\n讲微信").unwrap();
        let (tx, rx) = broadcast::channel(1024);
        fx.mgr = RunManager::new(
            cfg,
            Store::open(fx.dir.join("store")),
            tx,
            noop_notifier(),
            false,
        );
        fx.rx = rx;
        (fx, notes)
    }

    async fn wait_pub(
        mgr: &RunManager,
        what: &str,
        f: impl Fn(&Publication) -> bool,
    ) -> Publication {
        for _ in 0..200 {
            if let Some(p) = mgr.record("x").publications.last() {
                if f(p) {
                    return p.clone();
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!(
            "timed out waiting for {what}: {:#?}",
            mgr.record("x").publications
        );
    }

    async fn drafted(fx: &Fixture) -> Publication {
        let p = fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await
            .unwrap();
        assert_eq!(p.status, PubStatus::Drafting);
        wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await
    }

    fn last_argv(dir: &Path) -> Vec<String> {
        let all = fs::read_to_string(dir.join("argv.txt")).unwrap();
        let calls: Vec<&str> = all
            .split("---\n")
            .filter(|c| !c.trim().is_empty())
            .collect();
        calls.last().unwrap().lines().map(str::to_string).collect()
    }

    #[tokio::test]
    async fn selected_cli_drafts_and_posts_only_with_the_platform_mcp() {
        for agent in [Agent::Claude, Agent::Codex] {
            let tmp = tempfile::tempdir().unwrap();
            let cli = tmp.path().join(agent.name());
            fs::write(&cli, r#"#!/bin/sh
set -e
printf '%s\n' "$@" >> calls; echo --- >> calls
case "$*" in
*@@draft*)
    test -z "$SHIZHEN_SHUSHU_TOKEN"
    if [ "$1" = exec ]; then
        echo '{"type":"item.completed","item":{"type":"agent_message","text":"起草中"}}'
        printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"@@draft {\"title\":\"标题\",\"desc\":\"正文\"}"}}' '{"type":"turn.completed"}'
    else
        printf '%s\n' '{"type":"result","result":"@@draft {\"title\":\"标题\",\"desc\":\"正文\"}"}'
    fi ;;
*@@published*)
    test "$SHIZHEN_SHUSHU_TOKEN" = fake-secret
    if [ "$1" = exec ]; then
        printf '%s\n' '{"type":"item.started","item":{"type":"mcp_tool_call","id":"p","tool":"xhs_publish_note"}}' '{"type":"item.completed","item":{"type":"mcp_tool_call","id":"p","tool":"xhs_publish_note","status":"failed","error":{"message":"已失效"}}}' '{"type":"turn.completed"}'
    else
        printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"p","name":"mcp__shushu__xhs_publish_note"}]}}' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"p","content":[{"text":"已失效"}],"is_error":true}]}}' '{"type":"result","result":"@@failed 发布失败"}'
    fi ;;
*) exit 1 ;;
esac
"#).unwrap();
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
            let (url, seen) = fake(|tool, _| match tool {
                "" => json!({"tools":[{"name":"xhs_publish_note"}]}),
                "xhs_list_notes" => text(json!({"posts":[]})),
                _ => panic!("unexpected tool: {tool}"),
            }).await;
            let fx = fixture_cfg(&["fail"], noop_notifier(), |c| {
                c.agent = Some(agent);
                c.shushu_url = url.clone();
                c.shushu_token = Some("fake-secret".into());
                if agent == Agent::Codex {
                    c.codex = Some(cli.display().to_string());
                } else {
                    c.claude = Some(cli.display().to_string());
                }
            });
            fs::write(fx.mgr.root().join("projects/demo/x/builds/v001/x.mp4"), b"mp4").unwrap();
            let p = drafted(&fx).await;
            assert_eq!(p.title, "标题");
            assert_eq!(p.desc, "正文");
            fx.mgr.confirm_publish("x", &p.id, p.title, p.desc, None).await.unwrap();
            let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
            assert_eq!(p.status, PubStatus::Failed, "{p:?}");
            assert_eq!(p.error.as_deref(), Some("已失效"));
            let calls = fs::read_to_string(fx.mgr.root().join("calls")).unwrap();
            let mut calls = calls.split("---\n");
            let draft = calls.next().unwrap();
            let post = calls.next().unwrap();
            assert!(!draft.contains("SHIZHEN_SHUSHU_TOKEN"));
            assert!(draft.contains(if agent == Agent::Codex { "--ephemeral" } else { "--no-session-persistence" }));
            assert!(post.contains(&url) && post.contains("SHIZHEN_SHUSHU_TOKEN"));
            assert!(post.contains(if agent == Agent::Codex { "mcp_servers.shushu.enabled_tools" } else { "mcp__shushu__xhs_publish_note" }));
            assert!(!post.contains("fake-secret"));
            assert!(!fx.dir.join("argv.txt").exists());
            assert!(seen.lock().unwrap().iter().all(|x| x == "Bearer fake-secret"));
        }
    }

    #[tokio::test]
    async fn missing_platform_tool_stops_before_starting_the_cli() {
        let (url, _) = fake(|_, _| json!({"tools":[]})).await;
        let fx = fixture_cfg(&["fail"], noop_notifier(), |c| {
            c.agent = Some(Agent::Codex);
            c.codex = Some(c.bp.clone());
            c.shushu_url = url;
            c.shushu_token = Some("s".into());
        });
        fs::write(fx.mgr.root().join("projects/demo/x/builds/v001/x.mp4"), b"mp4").unwrap();
        fx.mgr.publish_now("x", "v001", "xiaohongshu:a", "测试", "标题".into(), "正文".into(), true, "发布").await.unwrap();
        let p = wait_pub(&fx.mgr, "MCP unavailable", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Failed);
        assert!(p.error.unwrap().contains("发布 MCP 工具 xhs_publish_note 不可用"));
        assert!(!fx.dir.join("argv.txt").exists());
    }

    #[tokio::test]
    async fn draft_fills_title_and_desc() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        let p = drafted(&fx).await;
        assert_eq!(p.title, "十个技巧");
        assert_eq!(p.desc, "第一段\n#微信");
        let argv = last_argv(&fx.dir);
        assert!(argv
            .windows(2)
            .any(|a| a == ["--model", "provider/test-model"]));
        assert!(argv.contains(&"--no-tools".to_string()), "{argv:?}");
        assert!(argv.contains(&"--no-session".to_string()), "{argv:?}");
        assert!(!argv.contains(&"--resume".to_string()), "{argv:?}");
        assert!(
            argv.iter().any(|a| a.contains("讲微信")),
            "the brief is inlined"
        );
    }

    #[tokio::test]
    async fn publish_found_on_readback_is_published() {
        let (fx, notes) = publish_fixture(&["draft", "posted"]).await;
        let p = drafted(&fx).await;
        notes.lock().unwrap().push(note("n9", "改过的标题"));
        let started = fx
            .mgr
            .confirm_publish("x", &p.id, "改过的标题".into(), "正文".into(), None)
            .await
            .unwrap();
        assert_eq!(started.status, PubStatus::Publishing);
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("n9"));
        assert_eq!(
            p.url.as_deref(),
            Some("https://www.xiaohongshu.com/explore/n9")
        );
        assert!(p.published_at.is_some());
        let argv = last_argv(&fx.dir);
        assert!(!argv.contains(&"--no-tools".to_string()));
        let call = argv.join("\n");
        assert!(
            call.contains("\"title\": \"改过的标题\"") && call.contains("\"private\": false"),
            "{call}"
        );
    }

    #[tokio::test]
    async fn altered_title_is_not_published() {
        let (fx, notes) = publish_fixture(&["draft", "posted"]).await;
        let p = drafted(&fx).await;
        notes.lock().unwrap().push(note("n9", "AI 改的标题"));
        fx.mgr
            .confirm_publish("x", &p.id, "确认的标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Unknown);
        assert!(p.note_id.is_none());
    }

    #[tokio::test]
    async fn reported_failure_is_failed_and_reconfirmable() {
        let (fx, _) = publish_fixture(&["draft", "postfail", "postslow"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "failed", |p| p.status == PubStatus::Failed).await;
        assert_eq!(p.error.as_deref(), Some("账号已失效"));
        let again = fx
            .mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        assert_eq!(again.status, PubStatus::Publishing);
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn publish_crash_after_post_is_unknown() {
        let (fx, _) = publish_fixture(&["draft", "crash"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Unknown);
        assert!(fx
            .mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn verify_turns_unknown_into_published() {
        let (fx, notes) = publish_fixture(&["draft", "crash"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "unknown", |p| p.status == PubStatus::Unknown).await;
        let still = fx.mgr.verify_publication("x", &p.id).await.unwrap();
        assert_eq!(still.status, PubStatus::Unknown);
        notes.lock().unwrap().push(note("n7", "标题"));
        let found = fx.mgr.verify_publication("x", &p.id).await.unwrap();
        assert_eq!(found.status, PubStatus::Published);
        assert_eq!(found.note_id.as_deref(), Some("n7"));
    }

    #[tokio::test]
    async fn chat_message_during_publish_runs_alongside() {
        let (fx, _) = publish_fixture(&["draft", "posthang", "reply"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "posting", |p| {
            p.stage.as_deref() == Some("上传并提交")
        })
        .await;
        assert_eq!(p.status, PubStatus::Publishing);
        fx.mgr
            .submit("x", RunKind::Feedback, "这版多长".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "replied", |r| {
            r.runs.last().map(|r| r.status) == Some(RunStatus::Replied)
        })
        .await;
        let p = fx.mgr.record("x").publications.pop().unwrap();
        assert_eq!(
            p.status,
            PubStatus::Publishing,
            "the post was not interrupted"
        );
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn draft_starts_while_a_run_is_going() {
        let (fx, _) = publish_fixture(&["slow", "draft"]).await;
        fx.mgr
            .submit("x", RunKind::Feedback, "改".into(), vec![])
            .await
            .unwrap();
        wait_for(&fx.mgr, "working", |r| last(r).status == RunStatus::Working).await;
        drafted(&fx).await;
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn confirm_rejects_long_title() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        let p = drafted(&fx).await;
        let r = fx
            .mgr
            .confirm_publish("x", &p.id, "字".repeat(21), "正文".into(), None)
            .await;
        assert!(matches!(r, Err(CreationError::Invalid(_))), "{:?}", r.err());
    }

    #[tokio::test]
    async fn draft_needs_a_video_and_shushu() {
        let fx = fixture(&["draft"]);
        let r = fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await;
        assert!(matches!(r, Err(CreationError::NoShushu)), "{:?}", r.err());
        let (fx, _) = publish_fixture(&["draft"]).await;
        fs::remove_file(fx.mgr.root().join("projects/demo/x/builds/v001/x.mp4")).unwrap();
        let r = fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await;
        assert!(matches!(r, Err(CreationError::Invalid(_))), "{:?}", r.err());
    }

    // ---- review fixes ----

    #[tokio::test]
    async fn timed_out_post_with_failed_marker_is_unknown() {
        let (fx, _) = publish_fixture(&["draft", "posttimeout"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Unknown, "{:?}", p.error);
    }

    #[tokio::test]
    async fn post_call_without_result_is_unknown() {
        let (fx, _) = publish_fixture(&["draft", "postnoend"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Unknown);
    }

    #[tokio::test]
    async fn tool_error_before_posting_is_failed() {
        let (fx, _) = publish_fixture(&["draft", "posterror"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Failed);
        assert_eq!(p.error.as_deref(), Some("账号已失效"));
    }

    #[tokio::test]
    async fn reconfirm_finds_a_late_note_instead_of_posting_again() {
        let (fx, notes) = publish_fixture(&["draft", "posterror", "posted"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        wait_pub(&fx.mgr, "failed", |p| p.status == PubStatus::Failed).await;
        notes.lock().unwrap().push(note("n5", "标题"));
        let p = fx
            .mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        assert_eq!(p.status, PubStatus::Published);
        assert_eq!(p.note_id.as_deref(), Some("n5"));
        let calls = fs::read_to_string(fx.dir.join("count")).unwrap();
        assert_eq!(calls.trim(), "2", "no third bp: nothing posted again");
        // Failed can be checked too.
        let v = fx.mgr.verify_publication("x", &p.id).await.unwrap();
        assert_eq!(v.status, PubStatus::Published);
    }

    #[tokio::test]
    async fn not_posted_turns_unknown_into_failed() {
        let (fx, _) = publish_fixture(&["draft", "crash"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "unknown", |p| p.status == PubStatus::Unknown).await;
        // Another draft for the same account must not slip past it.
        let r = fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await;
        assert!(matches!(r, Err(CreationError::Invalid(_))), "{:?}", r.err());
        let p = fx.mgr.mark_not_posted("x", &p.id).await.unwrap();
        assert_eq!(p.status, PubStatus::Failed);
        // Once the user has looked, a fresh draft for that account may start.
        assert!(fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn project_cannot_be_forgotten_mid_publish() {
        let (fx, _) = publish_fixture(&["draft", "postslow"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        assert!(matches!(fx.mgr.forget("x"), Err(CreationError::Publishing)));
        fx.mgr.shutdown();
    }

    #[tokio::test]
    async fn posting_bp_gets_a_config_with_shushu() {
        let (fx, _) = publish_fixture(&["draft", "posted"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        let env = fs::read_to_string(fx.dir.join("env.txt")).unwrap();
        let dirs: Vec<&str> = env.lines().collect();
        assert_eq!(dirs[0], "", "the draft runs on the normal config");
        let cfg = fs::read_to_string(std::path::Path::new(dirs[1]).join("config.toml")).unwrap();
        assert!(
            cfg.contains("[mcp.shushu]")
                && cfg.contains("Bearer t")
                && cfg.contains("call_timeout_secs = 3900"),
            "{cfg}"
        );
    }

    // ---- 视频号 ----

    async fn drafted_for_channels(fx: &Fixture) -> Publication {
        fx.mgr
            .start_draft("x", "v001", "channels:c", "yryic", "发到视频号")
            .await
            .unwrap();
        wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await
    }

    #[tokio::test]
    async fn a_channels_post_goes_to_its_endpoint_and_is_found_by_its_description() {
        let (fx, notes) = publish_fixture(&["chdraft", "posted"]).await;
        let p = drafted_for_channels(&fx).await;
        assert_eq!(p.platform, "channels");
        assert_eq!(p.title, "手相到底准不准");
        let draft_call = last_argv(&fx.dir).join("\n");
        assert!(
            draft_call.contains("视频号") && draft_call.contains("短标题"),
            "{draft_call}"
        );
        notes.lock().unwrap().push(
            json!({"id": "export/1", "title": null, "text": "掌纹是折痕 \n#手相",
            "visibility": "public", "publishedAt": chrono::Utc::now().to_rfc3339(), "url": null}),
        );
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("export/1"));
        assert_eq!(p.url, None, "a 视频号 post has no web page");
        let call = last_argv(&fx.dir).join("\n");
        assert!(call.contains("channels_publish"), "{call}");
        assert!(
            call.contains("\"shortTitle\": \"手相到底准不准\""),
            "{call}"
        );
        assert!(
            !call.contains("xhs_publish_note") && !call.contains("\"private\""),
            "{call}"
        );
        let env = fs::read_to_string(fx.dir.join("env.txt")).unwrap();
        let posting = env.lines().last().unwrap();
        let cfg = fs::read_to_string(Path::new(posting).join("config.toml")).unwrap();
        assert!(cfg.contains("/mcp/channels"), "{cfg}");
    }

    fn ffmpeg(args: &[&str]) {
        let ok = std::process::Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error"])
            .args(args)
            .status()
            .unwrap()
            .success();
        assert!(ok, "ffmpeg {args:?}");
    }

    /// The first frame's middle pixel, as RGB.
    fn first_pixel(video: &Path) -> [u8; 3] {
        let out = std::process::Command::new("ffmpeg")
            .args(["-loglevel", "error", "-i"])
            .arg(video)
            .args([
                "-frames:v",
                "1",
                "-vf",
                "crop=2:2",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ])
            .output()
            .unwrap();
        [out.stdout[0], out.stdout[1], out.stdout[2]]
    }

    fn duration(video: &Path) -> f64 {
        let out = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
            ])
            .arg(video)
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
    }

    // ---- 抖音 ----

    #[tokio::test]
    async fn a_douyin_post_goes_public_to_its_endpoint_and_is_found_by_its_caption() {
        let (fx, notes) = publish_fixture(&["chdraft", "posted"]).await;
        fx.mgr
            .start_draft("x", "v001", "douyin:d", "全占", "发到抖音")
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await;
        assert_eq!(p.platform, "douyin");
        let draft_call = last_argv(&fx.dir).join("\n");
        assert!(
            draft_call.contains("抖音") && !draft_call.contains("小红书"),
            "{draft_call}"
        );
        // Douyin keeps the title and the description as one caption.
        notes.lock().unwrap().push(
            json!({"id": "7704", "title": "手相到底准不准 掌纹是折痕\n#手相", "text": "手相到底准不准 掌纹是折痕\n#手相",
            "visibility": "public", "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.douyin.com/video/7704"}),
        );
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("7704"));
        assert_eq!(p.url.as_deref(), Some("https://www.douyin.com/video/7704"));
        let call = last_argv(&fx.dir).join("\n");
        assert!(
            call.contains("douyin_publish") && call.contains("\"video\""),
            "{call}"
        );
        assert!(
            call.contains("\"visibility\": \"public\""),
            "not public unless a 运营 plan says so: {call}"
        );
        let env = fs::read_to_string(fx.dir.join("env.txt")).unwrap();
        let cfg =
            fs::read_to_string(Path::new(env.lines().last().unwrap()).join("config.toml")).unwrap();
        assert!(cfg.contains("/mcp/douyin"), "{cfg}");
    }

    // ---- 哔哩哔哩 ----

    #[tokio::test]
    async fn a_bilibili_post_goes_public_with_its_tags_and_is_found_by_its_title() {
        let (fx, notes) = publish_fixture(&["bldraft", "posted"]).await;
        fx.mgr
            .start_draft("x", "v001", "bilibili:b", "全占", "发到B站")
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await;
        assert_eq!(p.platform, "bilibili");
        assert_eq!(p.tags, ["手相", "科普"]);
        assert_eq!(p.entries.last().unwrap().tags, ["手相", "科普"]);
        let draft_call = last_argv(&fx.dir).join("\n");
        assert!(
            draft_call.contains("B 站")
                && draft_call.contains("tags")
                && !draft_call.contains("小红书"),
            "{draft_call}"
        );
        // Without tags of its own, a confirm keeps the draft's; bad ones are refused.
        assert!(fx
            .mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), Some(vec![]))
            .await
            .is_err());
        notes.lock().unwrap().push(
            json!({"id": "BV1xx", "title": "手相到底准不准", "text": "掌纹是折痕",
            "visibility": "public", "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.bilibili.com/video/BV1xx"}),
        );
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("BV1xx"));
        assert_eq!(
            p.url.as_deref(),
            Some("https://www.bilibili.com/video/BV1xx")
        );
        let call = last_argv(&fx.dir).join("\n");
        assert!(
            call.contains("bilibili_publish") && call.contains("\"tid\": 21"),
            "{call}"
        );
        assert!(call.contains("\"手相\",\n    \"科普\""), "{call}");
        assert!(
            call.contains("\"visibility\": \"public\""),
            "not public unless a 运营 plan says so: {call}"
        );
        let env = fs::read_to_string(fx.dir.join("env.txt")).unwrap();
        let cfg =
            fs::read_to_string(Path::new(env.lines().last().unwrap()).join("config.toml")).unwrap();
        assert!(cfg.contains("/mcp/bilibili"), "{cfg}");
    }

    // ---- 横版 / 竖版 ----

    /// A real video of `w`×`h` as `builds/<v>/x.mp4`, with a manifest.
    fn sized_version(fx: &Fixture, v: &str, w: u32, h: u32) {
        let dir = fx.mgr.root().join("projects/demo/x/builds").join(v);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("manifest.json"), r#"{"created":"c","duration":1}"#).unwrap();
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            &format!("color=c=red:s={w}x{h}:r=30:d=1"),
            "-pix_fmt",
            "yuv420p",
            dir.join("x.mp4").to_str().unwrap(),
        ]);
    }

    #[tokio::test]
    async fn a_landscape_platform_posts_the_newest_landscape_version() {
        let (fx, _) = publish_fixture(&["ytdraft"]).await;
        sized_version(&fx, "v001", 320, 180);
        sized_version(&fx, "v002", 300, 400);
        let p = fx
            .mgr
            .start_draft("x", "v002", "youtube:UC1", "全占", "发到YouTube")
            .await
            .unwrap();
        assert_eq!(p.version, "v001", "v002 is portrait");
        // Moving it to a portrait platform is refused: v001 is landscape.
        let p = wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await;
        let err = fx
            .mgr
            .set_account("x", &p.id, "douyin:d", "全占")
            .await
            .unwrap_err();
        assert!(format!("{err:?}").contains("竖版（3:4）"), "{err:?}");
    }

    #[tokio::test]
    async fn no_landscape_version_means_no_bilibili_post() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        sized_version(&fx, "v001", 300, 400);
        let err = fx
            .mgr
            .start_draft("x", "v001", "bilibili:1", "废物程序员", "发到B站")
            .await
            .unwrap_err();
        assert!(
            format!("{err:?}").contains("哔哩哔哩要横版（16:9）的视频"),
            "{err:?}"
        );
        // A portrait platform takes it as asked.
        let p = fx
            .mgr
            .start_draft("x", "v001", "xiaohongshu:a", "全占", "发到小红书")
            .await
            .unwrap();
        assert_eq!(p.version, "v001");
    }

    // ---- YouTube ----

    #[tokio::test]
    async fn a_youtube_post_goes_public_with_its_tags_and_is_found_by_its_title() {
        let (fx, notes) = publish_fixture(&["ytdraft", "posted"]).await;
        fx.mgr
            .start_draft("x", "v001", "youtube:UC1", "全占", "发到YouTube")
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "drafted", |p| p.status == PubStatus::Drafted).await;
        assert_eq!(p.platform, "youtube");
        assert_eq!(p.title, "Is palm reading real?");
        assert_eq!(p.tags, ["palm reading", "palmistry"]);
        assert_eq!(
            p.entries.last().unwrap().tags,
            ["palm reading", "palmistry"]
        );
        let draft_call = last_argv(&fx.dir).join("\n");
        assert!(
            draft_call.contains("YouTube")
                && draft_call.contains("tags")
                && !draft_call.contains("小红书"),
            "{draft_call}"
        );
        // Tags YouTube would refuse are refused before anything runs.
        assert!(fx
            .mgr
            .confirm_publish(
                "x",
                &p.id,
                p.title.clone(),
                p.desc.clone(),
                Some(vec!["a,b".into()])
            )
            .await
            .is_err());
        notes.lock().unwrap().push(
            json!({"id": "dQw4w9WgXcQ", "type": "video", "title": "Is palm reading real?", "text": "Palm lines are creases.",
            "visibility": null, "publishedAt": chrono::Utc::now().to_rfc3339(),
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "extra": {"status": "VIDEO_STATUS_UPLOADED"}}),
        );
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(
            p.url.as_deref(),
            Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        );
        assert_eq!(p.audience.as_deref(), Some("public"));
        let call = last_argv(&fx.dir).join("\n");
        assert!(call.contains("youtube_publish"), "{call}");
        assert!(
            call.contains("\"palm reading\",\n    \"palmistry\""),
            "{call}"
        );
        assert!(call.contains("\"visibility\": \"public\""), "{call}");
        assert!(!call.contains("\"cover\""), "{call}");
        let env = fs::read_to_string(fx.dir.join("env.txt")).unwrap();
        let cfg =
            fs::read_to_string(Path::new(env.lines().last().unwrap()).join("config.toml")).unwrap();
        assert!(cfg.contains("/mcp/youtube"), "{cfg}");
    }

    /// A 1 s red build with a blue 3:4 cover beside it; returns the build.
    fn red_build_blue_cover(fx: &Fixture) -> PathBuf {
        let v1 = fx.mgr.root().join("projects/demo/x/builds/v001");
        let original = v1.join("x.mp4");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=300x400:r=30:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:d=1",
            "-shortest",
            "-pix_fmt",
            "yuv420p",
            original.to_str().unwrap(),
        ]);
        let cover = v1.join("cover_3x4.png");
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=300x400",
            "-frames:v",
            "1",
            cover.to_str().unwrap(),
        ]);
        original
    }

    /// The video path a post's bp call uploaded.
    fn posted_video(fx: &Fixture) -> PathBuf {
        let call = last_argv(&fx.dir).join("\n");
        call.lines()
            .find_map(|l| l.trim().strip_prefix("\"video\": \""))
            .map(|v| PathBuf::from(v.trim_end_matches(['"', ','])))
            .expect("a video in the call")
    }

    #[tokio::test]
    async fn a_channels_post_opens_on_its_cover() {
        let (fx, notes) = publish_fixture(&["chdraft", "posted"]).await;
        let original = red_build_blue_cover(&fx);
        let p = drafted_for_channels(&fx).await;
        notes
            .lock()
            .unwrap()
            .push(json!({"id": "export/2", "title": "手相到底准不准",
            "text": "", "visibility": "public", "publishedAt": chrono::Utc::now().to_rfc3339()}));
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Published, "{p:?}");
        let posted = posted_video(&fx);
        assert_ne!(posted, original, "the merged copy goes, not the build");
        let [r, _, b] = first_pixel(&posted);
        assert!(b > 200 && r < 50, "opens on the cover: {r} {b}");
        assert!(
            (duration(&posted) - 1.5).abs() < 0.15,
            "{}",
            duration(&posted)
        );
        assert_eq!(
            first_pixel(&original)[0] > 200,
            true,
            "the build is untouched"
        );
    }

    #[tokio::test]
    async fn a_failed_channels_call_is_a_failure() {
        let (fx, _) = publish_fixture(&["chdraft", "chposterror"]).await;
        let p = drafted_for_channels(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, p.title.clone(), p.desc.clone(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "failed", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Failed, "{p:?}");
    }

    #[tokio::test]
    async fn a_channels_title_is_a_short_title() {
        let (fx, _) = publish_fixture(&["chdraft"]).await;
        let p = drafted_for_channels(&fx).await;
        let r = fx
            .mgr
            .confirm_publish("x", &p.id, "太短".into(), p.desc.clone(), None)
            .await;
        assert!(matches!(r, Err(CreationError::Invalid(_))), "{:?}", r.err());
    }

    #[tokio::test]
    async fn switching_to_a_channels_account_switches_the_platform() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        let p = drafted(&fx).await;
        let p = fx
            .mgr
            .set_account("x", &p.id, "channels:c", "yryic")
            .await
            .unwrap();
        assert_eq!(p.platform, "channels");
    }

    // ---- publishing in the chat ----

    #[tokio::test]
    async fn entries_keep_the_conversation() {
        let (fx, _) = publish_fixture(&["draft", "draft"]).await;
        let p = drafted(&fx).await;
        let kinds = |p: &Publication| p.entries.iter().map(|e| e.kind.clone()).collect::<Vec<_>>();
        assert_eq!(kinds(&p), ["request", "draft"]);
        assert_eq!(p.entries[0].text, "发到小红书");
        assert_eq!(p.entries[1].title, "十个技巧");
        fx.mgr
            .redraft("x", &p.id, Some("标题再短一点".into()))
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "redrafted", |p| {
            p.status == PubStatus::Drafted && p.entries.len() == 4
        })
        .await;
        assert_eq!(kinds(&p), ["request", "draft", "request", "draft"]);
        assert_eq!(p.entries[2].text, "标题再短一点");
        let call = last_argv(&fx.dir).join("\n");
        assert!(
            call.contains("标题再短一点") && call.contains("十个技巧"),
            "the instruction and the last draft reach bp"
        );
    }

    #[tokio::test]
    async fn account_can_change_before_posting() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        let p = drafted(&fx).await;
        let p = fx
            .mgr
            .set_account("x", &p.id, "xiaohongshu:b", "全能薯薯")
            .await
            .unwrap();
        assert_eq!(p.account_id, "xiaohongshu:b");
        assert_eq!(p.nickname, "全能薯薯");
    }

    #[tokio::test]
    async fn stopping_a_post_kills_its_bp_and_it_can_be_posted_again() {
        let (fx, _) = publish_fixture(&["draft", "stubborn", "posted"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        wait_pub(&fx.mgr, "bp started", |p| p.pgid.is_some()).await;
        let stopping = fx.mgr.stop_publication("x", &p.id).await.unwrap();
        assert!(stopping.stopping);
        // The stubborn bp would sleep 30 s; settling within wait_pub's 10 s means it was killed.
        let p = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Failed);
        assert_eq!(p.error.as_deref(), Some("已停止发布，小红书上没有这条"));
        assert!(!p.stopping);
        assert!(fx
            .mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn stopping_a_redraft_keeps_the_draft_there_was() {
        let (fx, _) = publish_fixture(&["draft", "stubborn"]).await;
        let p = drafted(&fx).await;
        fx.mgr
            .redraft("x", &p.id, Some("短一点".into()))
            .await
            .unwrap();
        wait_pub(&fx.mgr, "bp started", |p| p.pgid.is_some()).await;
        fx.mgr.stop_publication("x", &p.id).await.unwrap();
        let after = wait_pub(&fx.mgr, "settled", |p| !p.status.is_active()).await;
        assert_eq!(after.status, PubStatus::Drafted);
        assert_eq!(after.title, p.title);
        assert_eq!(after.error.as_deref(), Some("已停止写文案"));
    }

    #[tokio::test]
    async fn nothing_running_cannot_be_stopped() {
        let (fx, _) = publish_fixture(&["draft"]).await;
        let p = drafted(&fx).await;
        assert!(fx.mgr.stop_publication("x", &p.id).await.is_err());
    }

    #[tokio::test]
    async fn stage_clears_when_the_post_settles() {
        let (fx, notes) = publish_fixture(&["draft", "posted"]).await;
        let p = drafted(&fx).await;
        notes.lock().unwrap().push(note("n9", "标题"));
        fx.mgr
            .confirm_publish("x", &p.id, "标题".into(), "正文".into(), None)
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert!(p.stage.is_none());
    }

    #[tokio::test]
    async fn publish_now_posts_publicly_without_a_draft() {
        let (fx, notes) = publish_fixture(&["posted"]).await;
        notes.lock().unwrap().push(json!({"id": "n8", "title": "运营标题", "visibility": "public",
            "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.xiaohongshu.com/explore/n8"}));
        let p = fx
            .mgr
            .publish_now(
                "x",
                "v001",
                "xiaohongshu:b",
                "全能薯薯",
                "运营标题".into(),
                "正文".into(),
                true,
                "定时发布",
            )
            .await
            .unwrap();
        assert_eq!(p.status, PubStatus::Publishing);
        assert!(p.public);
        let kinds: Vec<&str> = p.entries.iter().map(|e| e.kind.as_str()).collect();
        assert_eq!(kinds, ["request", "draft"]);
        let p = wait_pub(&fx.mgr, "published", |p| p.status == PubStatus::Published).await;
        assert_eq!(p.note_id.as_deref(), Some("n8"));
        let call = last_argv(&fx.dir).join("\n");
        assert!(call.contains("\"private\": false"), "{call}");
    }

    #[tokio::test]
    async fn a_scheduled_douyin_post_opens_on_its_cover_too() {
        let (fx, notes) = publish_fixture(&["posted"]).await;
        let original = red_build_blue_cover(&fx);
        notes.lock().unwrap().push(json!({"id": "7706", "title": "北约为何越扩越大 正文", "text": "北约为何越扩越大 正文", "visibility": "public",
            "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.douyin.com/video/7706"}));
        fx.mgr
            .publish_now(
                "x",
                "v001",
                "douyin:d",
                "全占",
                "北约为何越扩越大".into(),
                "正文".into(),
                true,
                "定时发布",
            )
            .await
            .unwrap();
        let p = wait_pub(&fx.mgr, "published", |p| !p.status.is_active()).await;
        assert_eq!(p.status, PubStatus::Published, "{p:?}");
        let posted = posted_video(&fx);
        assert_ne!(posted, original, "the merged copy goes, not the build");
        let [r, _, b] = first_pixel(&posted);
        assert!(b > 200 && r < 50, "opens on the cover: {r} {b}");
        let call = last_argv(&fx.dir).join("\n");
        assert!(call.contains("\"public\""), "still public: {call}");
    }
}
