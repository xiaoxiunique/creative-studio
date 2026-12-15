//! 运营助手: one conversation over every plan, for the 运营 board on the Mac
//! and the phone. Claude Code or Codex answers it, reaching the plans through
//! this server's own `/mcp/ops` tools; each keeps its own session, resumed
//! every turn.

use super::Ops;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

pub const AGENTS: [&str; 2] = ["claude", "codex"];
const DEFAULT_AGENT: &str = "claude";
const RUN_LIMIT: Duration = Duration::from_secs(10 * 60);
/// Earlier messages handed to an agent that has not been in the talk yet.
const CARRIED: usize = 12;
const TOKEN_ENV: &str = "SHIZHEN_OPS_TOKEN";
const FILE: &str = "_assistant.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    /// `user` or `agent`.
    pub role: String,
    pub text: String,
    pub at: String,
    /// For the agent's: `working`, `done` or `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// Which agent answered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantState {
    /// The agent picked last.
    #[serde(default)]
    pub agent: String,
    /// Each agent's own session.
    #[serde(default)]
    pub sessions: BTreeMap<String, String>,
    #[serde(default)]
    pub messages: Vec<AssistantMessage>,
}

/// What lives only while the server runs.
#[derive(Default)]
pub(crate) struct Runtime {
    state: Option<AssistantState>,
    busy: bool,
    /// What the agent is doing now, from its last tool call.
    progress: Option<String>,
    /// Binaries by agent; found on first use unless set (tests).
    pub(crate) bins: BTreeMap<String, String>,
}

/// Where the agents reach the ops tools, and the token they send.
static MCP: OnceLock<(String, String)> = OnceLock::new();

pub fn configure(port: u16, token: &str) {
    let _ = MCP.set((
        format!("http://127.0.0.1:{port}/mcp/ops"),
        token.to_string(),
    ));
}

fn mcp() -> (String, String) {
    MCP.get()
        .cloned()
        .unwrap_or_else(|| ("http://127.0.0.1:8821/mcp/ops".into(), String::new()))
}

/// Directories a Finder-launched app's PATH lacks, where the CLIs live.
fn extra_dirs() -> Vec<String> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut v: Vec<String> = [".local/bin", ".claude/local", ".bun/bin", ".cargo/bin"]
        .iter()
        .map(|d| home.join(d).display().to_string())
        .collect();
    v.extend(["/opt/homebrew/bin".into(), "/usr/local/bin".into()]);
    v
}

fn search_path() -> String {
    let mut parts: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    for d in extra_dirs() {
        if !parts.contains(&d) {
            parts.push(d);
        }
    }
    parts.join(":")
}

fn find_bin(name: &str) -> String {
    search_path()
        .split(':')
        .map(|d| std::path::Path::new(d).join(name))
        .find(|p| p.is_file())
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| name.to_string())
}

/// What a tool call is doing, for the line under the working bubble.
pub fn describe(tool: &str, args: &Value) -> String {
    let tool = tool.rsplit("__").next().unwrap_or(tool);
    let name = args["name"].as_str().unwrap_or("");
    match tool {
        "ops_list_plans" => "在看所有选题".into(),
        "ops_get_plan" => format!("在看「{name}」"),
        "ops_accounts" => "在查能发的账号".into(),
        "ops_create_plan" => format!("在建选题「{name}」"),
        "ops_update_plan" => format!("在改「{name}」"),
        "ops_tell_plan" => format!("在给「{name}」的运营 AI 传话"),
        _ => "在查资料".into(),
    }
}

fn system_prompt(clock_on: bool) -> String {
    let now = chrono::Local::now().format("%Y-%m-%d %H:%M（%A）");
    let clock = if clock_on {
        "运营时钟开着：各选题的运营 AI 每天排期，视频按排期做、到点发。"
    } else {
        "运营时钟现在关着：各选题不排期、不做视频、不发帖，ops_tell_plan 会失败。需要时告诉用户在拾帧的配置里打开（`~/.config/shizhen/config.toml` 的 `[ops] enabled = true`，再重启拾帧）。"
    };
    format!(
        "你是「拾帧」的运营助手，用户在 Mac 或手机的运营板块跟你聊。现在是 {now}。\n\
         运营的一切都在 ops 工具里：ops_list_plans 看所有选题和每天每条的状态；ops_get_plan 看一个选题的配置、排期、数据和它自己的运营 AI 的对话；ops_accounts 看能发的账号；ops_create_plan 建选题；ops_update_plan 改选题（时段、每天几条、账号、定位、题材类别、自动发布、热点）；ops_tell_plan 给某个选题自己的运营 AI 传话——排期、换题、选题方向、某一天讲什么，都交给它。\n\
         {clock}\n\
         - 先用工具看清现状再回答，说到具体的选题、日期、条数。用户叫选题时可能用产品名，对上 name。\n\
         - 用户要改，就直接改，改完一句话说清改了什么。会让视频真的发出去的改动（打开自动发布、加发布账号、加时段）先跟用户确认一句再改。\n\
         - 工具做不到的（删选题、确认或重做某一条视频、发评论回复）告诉用户在界面哪里点：运营板块顶上切选题，「排期」里点那一条。\n\
         - 回答简短，中文口语，可以用 Markdown 列表和表格，不要客套。"
    )
}

impl Ops {
    fn assistant_file(&self) -> std::path::PathBuf {
        self.inner.store.dir.join(FILE)
    }

    fn with_assistant<R>(&self, f: impl FnOnce(&mut Runtime) -> R) -> R {
        let mut rt = self
            .inner
            .assistant
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if rt.state.is_none() {
            let mut st: AssistantState = std::fs::read_to_string(self.assistant_file())
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_default();
            // A turn the server died in will never finish.
            for m in st.messages.iter_mut() {
                if m.status.as_deref() == Some("working") {
                    m.status = Some("failed".into());
                    m.text = "这一轮被打断了，再说一次试试".into();
                }
            }
            rt.state = Some(st);
        }
        f(&mut rt)
    }

    fn save_assistant(&self, st: &AssistantState) {
        let dir = &self.inner.store.dir;
        let tmp = dir.join(format!(".{FILE}.tmp"));
        let result = std::fs::create_dir_all(dir)
            .and_then(|_| std::fs::write(&tmp, serde_json::to_vec_pretty(st).unwrap_or_default()))
            .and_then(|_| std::fs::rename(&tmp, self.assistant_file()));
        if let Err(e) = result {
            eprintln!("ops: saving assistant: {e}");
        }
    }

    /// The talk for the board.
    pub fn assistant_json(&self) -> Value {
        self.with_assistant(|rt| {
            let st = rt.state.as_ref().expect("loaded");
            let agent = if st.agent.is_empty() {
                DEFAULT_AGENT
            } else {
                &st.agent
            };
            json!({
                "agent": agent,
                "agents": AGENTS,
                "busy": rt.busy,
                "progress": if rt.busy { rt.progress.clone() } else { None },
                "messages": st.messages,
            })
        })
    }

    /// Start over: the talk and both sessions go.
    pub fn assistant_reset(&self) -> Result<(), String> {
        self.with_assistant(|rt| {
            if rt.busy {
                return Err("助手正在回话，等这一轮做完".to_string());
            }
            let st = rt.state.as_mut().expect("loaded");
            st.messages.clear();
            st.sessions.clear();
            let st = st.clone();
            self.save_assistant(&st);
            Ok(())
        })
    }

    /// The user's message; the answer is filled in when the agent is done.
    pub fn assistant_say(&self, text: &str, agent: Option<&str>) -> Result<(), String> {
        let text = text.trim().to_string();
        if text.is_empty() {
            return Err("消息是空的".into());
        }
        if let Some(a) = agent.filter(|a| !AGENTS.contains(a)) {
            return Err(format!("不认识的助手：{a}"));
        }
        let (agent, session, prompt, bin) = self.with_assistant(|rt| {
            if rt.busy {
                return Err("助手正在回话，等这一轮做完".to_string());
            }
            let st = rt.state.as_mut().expect("loaded");
            let agent = agent
                .map(str::to_string)
                .or_else(|| Some(st.agent.clone()).filter(|a| !a.is_empty()))
                .unwrap_or_else(|| DEFAULT_AGENT.into());
            let session = st.sessions.get(&agent).cloned();
            let prompt = match &session {
                Some(_) => text.clone(),
                None => carried(&st.messages) + &text,
            };
            let now = crate::serve::server::now_iso();
            st.agent = agent.clone();
            st.messages.push(AssistantMessage {
                role: "user".into(),
                text: text.clone(),
                at: now.clone(),
                status: None,
                agent: None,
            });
            st.messages.push(AssistantMessage {
                role: "agent".into(),
                text: String::new(),
                at: now,
                status: Some("working".into()),
                agent: Some(agent.clone()),
            });
            let st = st.clone();
            self.save_assistant(&st);
            rt.busy = true;
            rt.progress = None;
            let bin = rt
                .bins
                .entry(agent.clone())
                .or_insert_with(|| match agent.as_str() {
                    "codex" => self
                        .mgr()
                        .codex()
                        .map(str::to_string)
                        .unwrap_or_else(|| find_bin("codex")),
                    _ => find_bin("claude"),
                })
                .clone();
            Ok((agent, session, prompt, bin))
        })?;
        let me = self.clone();
        tokio::spawn(async move {
            let system = system_prompt(me.enabled());
            let mut out = me
                .run_assistant(&bin, &agent, &system, &prompt, session.as_deref())
                .await;
            if session.is_some() && !out.ok && out.text.trim().is_empty() {
                // The session is gone (cleared, another machine): start a new one.
                out = me.run_assistant(&bin, &agent, &system, &prompt, None).await;
            }
            me.with_assistant(|rt| {
                let st = rt.state.as_mut().expect("loaded");
                if let Some(s) = out.session.clone() {
                    st.sessions.insert(agent.clone(), s);
                }
                if let Some(m) = st.messages.iter_mut().rev().find(|m| m.role == "agent") {
                    m.status = Some(if out.ok { "done" } else { "failed" }.into());
                    m.text = match (out.ok, out.text.trim()) {
                        (_, t) if !t.is_empty() => t.to_string(),
                        (true, _) => "（做完了，没有说话）".into(),
                        (false, _) if out.missing => {
                            format!("找不到 {agent}，先在这台 Mac 上装好并登录")
                        }
                        (false, _) => "这一轮没做成，再说一次试试".into(),
                    };
                    m.at = crate::serve::server::now_iso();
                }
                let st = st.clone();
                me.save_assistant(&st);
                rt.busy = false;
                rt.progress = None;
            });
        });
        Ok(())
    }

    fn set_progress(&self, p: String) {
        self.with_assistant(|rt| rt.progress = Some(p));
    }

    async fn run_assistant(
        &self,
        bin: &str,
        agent: &str,
        system: &str,
        prompt: &str,
        session: Option<&str>,
    ) -> Outcome {
        let (url, token) = mcp();
        let mut cmd = tokio::process::Command::new(bin);
        if agent == "codex" {
            cmd.arg("exec");
            if let Some(s) = session {
                cmd.arg("resume").arg(s);
            }
            let prompt = match session {
                Some(_) => prompt.to_string(),
                None => format!("{system}\n\n{prompt}"),
            };
            cmd.arg("--json")
                .arg("--skip-git-repo-check")
                .arg("-c")
                .arg("sandbox_mode=\"read-only\"")
                .arg("-c")
                .arg(format!("mcp_servers.ops.url=\"{url}\""))
                .arg("-c")
                .arg(format!(
                    "mcp_servers.ops.bearer_token_env_var=\"{TOKEN_ENV}\""
                ))
                .arg("-c")
                .arg("mcp_servers.ops.default_tools_approval_mode=\"approve\"")
                .arg(prompt);
        } else {
            let config = json!({"mcpServers": {"ops": {"type": "http", "url": url,
                "headers": {"Authorization": format!("Bearer ${{{TOKEN_ENV}}}")}}}});
            cmd.arg("-p")
                .arg(prompt)
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                .arg("--setting-sources")
                .arg("")
                .arg("--strict-mcp-config")
                .arg("--mcp-config")
                .arg(config.to_string())
                .arg("--tools")
                .arg("")
                .arg("--allowedTools")
                .arg("mcp__ops")
                .arg("--append-system-prompt")
                .arg(system);
            if let Some(s) = session {
                cmd.arg("--resume").arg(s);
            }
        }
        cmd.current_dir(self.root())
            .env("PATH", search_path())
            .env(TOKEN_ENV, token)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return Outcome {
                    missing: e.kind() == std::io::ErrorKind::NotFound,
                    ..Default::default()
                }
            }
        };
        let mut stderr = child.stderr.take().expect("piped stderr");
        let mut lines = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
        let read = async {
            let mut out = Outcome::default();
            let mut failed = false;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(e) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                match read_event(agent, &e) {
                    Event::Session(s) => out.session = Some(s),
                    Event::Tool(p) => self.set_progress(p),
                    Event::Text(t) => out.text = t,
                    Event::Failed => failed = true,
                    Event::None => {}
                }
            }
            let ok = child.wait().await.map(|s| s.success()).unwrap_or(false);
            out.ok = ok && !failed;
            let mut err = String::new();
            let _ = stderr.read_to_string(&mut err).await;
            if !out.ok && !err.trim().is_empty() {
                eprintln!("ops: assistant ({agent}): {}", err.trim());
            }
            out
        };
        tokio::time::timeout(RUN_LIMIT, read)
            .await
            .unwrap_or_default()
    }
}

/// Earlier messages, for an agent new to the talk.
fn carried(messages: &[AssistantMessage]) -> String {
    let done: Vec<&AssistantMessage> = messages
        .iter()
        .filter(|m| m.role == "user" || m.status.as_deref() == Some("done"))
        .collect();
    if done.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = done[done.len().saturating_sub(CARRIED)..]
        .iter()
        .map(|m| {
            format!(
                "{}：{}",
                if m.role == "user" { "用户" } else { "助手" },
                m.text
            )
        })
        .collect();
    format!(
        "（之前的对话，供参考）\n{}\n\n用户现在说：",
        lines.join("\n")
    )
}

enum Event {
    Session(String),
    Tool(String),
    Text(String),
    Failed,
    None,
}

/// One line of `claude -p --output-format stream-json` or `codex exec --json`.
fn read_event(agent: &str, e: &Value) -> Event {
    let kind = e["type"].as_str().unwrap_or("");
    if agent == "codex" {
        return match kind {
            "thread.started" => e["thread_id"]
                .as_str()
                .map_or(Event::None, |s| Event::Session(s.into())),
            "item.started" if e["item"]["type"] == "mcp_tool_call" => Event::Tool(describe(
                e["item"]["tool"].as_str().unwrap_or(""),
                &e["item"]["arguments"],
            )),
            "item.completed" if e["item"]["type"] == "agent_message" => {
                Event::Text(e["item"]["text"].as_str().unwrap_or("").into())
            }
            "turn.failed" => Event::Failed,
            _ => Event::None,
        };
    }
    match kind {
        "system" if e["subtype"] == "init" => e["session_id"]
            .as_str()
            .map_or(Event::None, |s| Event::Session(s.into())),
        "assistant" => {
            let content = e["message"]["content"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            content
                .iter()
                .rev()
                .find(|c| c["type"] == "tool_use")
                .map(|c| Event::Tool(describe(c["name"].as_str().unwrap_or(""), &c["input"])))
                .unwrap_or(Event::None)
        }
        "result" if e["is_error"] == true => Event::Failed,
        "result" => Event::Text(e["result"].as_str().unwrap_or("").into()),
        _ => Event::None,
    }
}

#[derive(Default)]
struct Outcome {
    text: String,
    session: Option<String>,
    ok: bool,
    /// The binary is not installed.
    missing: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::ops::routes::tests::serve_with;
    use std::os::unix::fs::PermissionsExt;

    /// A CLI that logs its argv and prints `lines` (after `delay` seconds).
    fn fake(dir: &std::path::Path, name: &str, delay: u32, lines: &[&str]) -> String {
        let script = dir.join(name);
        let out: String = lines
            .iter()
            .map(|l| format!("printf '%s\\n' '{l}'\n"))
            .collect();
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"{d}/{name}-argv.txt\"; echo --- >> \"{d}/{name}-argv.txt\"\nsleep {delay}\n{out}",
                d = dir.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    const CLAUDE: &[&str] = &[
        r#"{"type":"system","subtype":"init","session_id":"C1"}"#,
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__ops__ops_get_plan","input":{"name":"kandong"}}]}}"#,
        r#"{"type":"result","subtype":"success","is_error":false,"result":"kandong 明天排了 3 条。"}"#,
    ];
    const CODEX: &[&str] = &[
        r#"{"type":"thread.started","thread_id":"X1"}"#,
        r#"{"type":"item.started","item":{"type":"mcp_tool_call","tool":"ops_list_plans","arguments":{}}}"#,
        r#"{"type":"item.completed","item":{"type":"agent_message","text":"一共 3 个选题。"}}"#,
        r#"{"type":"turn.completed"}"#,
    ];

    async fn settled(ops: &Ops) {
        for _ in 0..300 {
            if ops.assistant_json()["busy"] == false {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("assistant never finished");
    }

    fn set_bins(ops: &Ops, bins: &[(&str, String)]) {
        ops.with_assistant(|rt| {
            for (k, v) in bins {
                rt.bins.insert(k.to_string(), v.clone());
            }
        });
    }

    #[tokio::test]
    async fn claude_answers_and_resumes_its_session() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with("true".into()).await;
        set_bins(&s.ops, &[("claude", fake(tmp.path(), "claude", 0, CLAUDE))]);
        let r = s
            .post("/api/ops/assistant/messages", json!({"text": "明天排了啥"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        settled(&s.ops).await;
        let v: Value = s
            .get("/api/ops/assistant")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(v["agent"], "claude");
        let m = v["messages"].as_array().unwrap();
        assert_eq!(m.len(), 2);
        assert_eq!(m[1]["text"], "kandong 明天排了 3 条。");
        assert_eq!(m[1]["status"], "done");
        assert_eq!(m[1]["agent"], "claude");

        s.ops.assistant_say("那后天呢", None).unwrap();
        settled(&s.ops).await;
        let argv = std::fs::read_to_string(tmp.path().join("claude-argv.txt")).unwrap();
        let mut runs = argv.split("---\n");
        let first = runs.next().unwrap();
        assert!(
            first.contains("--allowedTools\nmcp__ops") && first.contains("--strict-mcp-config"),
            "{first}"
        );
        assert!(!first.contains("--resume"));
        let second = runs.next().unwrap();
        assert!(second.contains("--resume\nC1"), "{second}");
        assert!(second.starts_with("-p\n那后天呢\n"), "{second}");
    }

    #[tokio::test]
    async fn switching_to_codex_carries_the_talk_and_keeps_both_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with("true".into()).await;
        set_bins(
            &s.ops,
            &[
                ("claude", fake(tmp.path(), "claude", 0, CLAUDE)),
                ("codex", fake(tmp.path(), "codex", 0, CODEX)),
            ],
        );
        s.ops.assistant_say("明天排了啥", None).unwrap();
        settled(&s.ops).await;
        s.ops.assistant_say("有几个选题", Some("codex")).unwrap();
        settled(&s.ops).await;
        let argv = std::fs::read_to_string(tmp.path().join("codex-argv.txt")).unwrap();
        assert!(argv.starts_with("exec\n--json"), "{argv}");
        assert!(argv.contains("default_tools_approval_mode"), "{argv}");
        assert!(
            argv.contains("明天排了啥") && argv.contains("kandong 明天排了 3 条。"),
            "{argv}"
        );
        let v = s.ops.assistant_json();
        assert_eq!(v["agent"], "codex");
        assert_eq!(v["messages"][3]["text"], "一共 3 个选题。");
        assert_eq!(v["messages"][3]["agent"], "codex");
        s.ops.assistant_say("再看看", None).unwrap();
        settled(&s.ops).await;
        let argv = std::fs::read_to_string(tmp.path().join("codex-argv.txt")).unwrap();
        assert!(
            argv.split("---\n")
                .nth(1)
                .unwrap()
                .starts_with("exec\nresume\nX1\n"),
            "{argv}"
        );
    }

    #[tokio::test]
    async fn one_turn_at_a_time_and_reset_waits_for_it() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with("true".into()).await;
        set_bins(&s.ops, &[("claude", fake(tmp.path(), "claude", 2, CLAUDE))]);
        s.ops.assistant_say("明天排了啥", None).unwrap();
        let v = s.ops.assistant_json();
        assert_eq!(v["busy"], true);
        assert_eq!(v["messages"][1]["status"], "working");
        let r = s
            .post("/api/ops/assistant/messages", json!({"text": "再说"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 409);
        let r = s
            .post("/api/ops/assistant/reset", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 409);
        settled(&s.ops).await;
        let r = s
            .post("/api/ops/assistant/reset", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(s.ops.assistant_json()["messages"], json!([]));
    }

    #[tokio::test]
    async fn bad_input_and_a_missing_cli_are_said_plainly() {
        let s = serve_with("true".into()).await;
        let r = s
            .post("/api/ops/assistant/messages", json!({"text": "  "}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let r = s
            .post(
                "/api/ops/assistant/messages",
                json!({"text": "hi", "agent": "bp"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        set_bins(&s.ops, &[("claude", "/nonexistent/claude".into())]);
        s.ops.assistant_say("hi", None).unwrap();
        settled(&s.ops).await;
        let v = s.ops.assistant_json();
        assert_eq!(v["messages"][1]["status"], "failed");
        assert!(v["messages"][1]["text"]
            .as_str()
            .unwrap()
            .contains("找不到 claude"));
    }

    #[test]
    fn tool_calls_read_as_what_the_assistant_is_doing() {
        assert_eq!(
            describe("mcp__ops__ops_update_plan", &json!({"name": "kandong"})),
            "在改「kandong」"
        );
        assert_eq!(describe("ops_list_plans", &json!({})), "在看所有选题");
    }
}
