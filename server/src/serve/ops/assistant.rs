//! 运营助手: one conversation over every plan, for the 运营 board on the Mac
//! and the phone. Claude Code or Codex answers it, reaching the plans through
//! this server's own `/mcp/ops` tools; each keeps its own session, resumed
//! every turn.

use super::Ops;
use crate::serve::creation::{
    agent::{Agent, Job},
    helper::{self, Mcp},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

pub const AGENTS: [&str; 2] = ["claude", "codex"];
const RUN_LIMIT: Duration = Duration::from_secs(10 * 60);
/// Earlier messages handed to an agent that has not been in the talk yet.
const CARRIED: usize = 12;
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
    pub(super) busy: bool,
    /// What the agent is doing now, from its last tool call.
    progress: Option<String>,
}

/// Where the agents reach the ops tools, and the token they send.
pub(crate) fn mcp(port: u16, token: &str) -> Mcp {
    Mcp {
        name: "ops",
        url: format!("http://127.0.0.1:{port}/mcp/ops"),
        token: token.to_string(),
        tools: vec![
            "ops_list_plans",
            "ops_get_plan",
            "ops_accounts",
            "ops_create_plan",
            "ops_update_plan",
            "ops_tell_plan",
        ],
        timeout: Duration::from_secs(120),
    }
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
        "运营时钟现在关着：各选题不排期、不做视频、不发帖，ops_tell_plan 会失败。需要时告诉用户在拍板的配置里打开（`~/.config/shizhen/config.toml` 的 `[ops] enabled = true`，再重启拍板）。"
    };
    format!(
        "你是「拍板」的运营助手，用户在 Mac 或手机的运营板块跟你聊。现在是 {now}。\n\
         运营的一切都在 ops 工具里：ops_list_plans 看所有选题和每天每条的状态；ops_get_plan 看一个选题的配置、排期、数据和它自己的运营 AI 的对话；ops_accounts 看能发的账号；ops_create_plan 建选题；ops_update_plan 改选题（时段、每天几条、账号、定位、题材类别、自动发布、热点）；ops_tell_plan 给某个选题自己的运营 AI 传话——排期、换题、选题方向、某一天讲什么，都交给它。\n\
         {clock}\n\
         - 先用工具看清现状再回答，说到具体的选题、日期、条数。用户叫选题时可能用产品名，对上 name。\n\
         - 用户要改，就直接改，改完一句话说清改了什么。会让视频真的发出去的改动（打开自动发布、加发布账号、加时段）先跟用户确认一句再改。\n\
         - 工具做不到的（删选题、确认或重做某一条视频、发评论回复）告诉用户在界面哪里点：运营板块顶上切选题，「排期」里点那一条。\n\
         - 回答简短，中文口语，可以用 Markdown 列表和表格，不要客套。"
    )
}

impl Ops {
    fn default_assistant(&self) -> &'static str {
        match self.mgr().config().agent {
            Some(Agent::Codex) => "codex",
            _ => "claude",
        }
    }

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
                self.default_assistant()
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
        let (agent, session, prompt) = self.with_assistant(|rt| {
            if rt.busy {
                return Err("助手正在回话，等这一轮做完".to_string());
            }
            let st = rt.state.as_mut().expect("loaded");
            let agent = agent
                .map(str::to_string)
                .or_else(|| Some(st.agent.clone()).filter(|a| !a.is_empty()))
                .unwrap_or_else(|| self.default_assistant().into());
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
            Ok((agent, session, prompt))
        })?;
        let me = self.clone();
        tokio::spawn(async move {
            let system = system_prompt(me.enabled());
            let mut out = me
                .run_assistant(&agent, &system, &prompt, session.as_deref())
                .await;
            if session.is_some() && out.lost_session {
                // The session is gone (cleared, another machine): start a new one.
                out = me.run_assistant(&agent, &system, &prompt, None).await;
            }
            me.with_assistant(|rt| {
                let st = rt.state.as_mut().expect("loaded");
                if let Some(s) = out.session.clone() {
                    st.sessions.insert(agent.clone(), s);
                }
                if let Some(m) = st.messages.iter_mut().rev().find(|m| m.role == "agent") {
                    m.status = Some(if out.ok { "done" } else { "failed" }.into());
                    m.text = match (out.ok, out.text.trim()) {
                        (false, _) if out.error.is_some() => out.error.unwrap(),
                        (_, t) if !t.is_empty() => t.to_string(),
                        (true, _) => "（做完了，没有说话）".into(),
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
        name: &str,
        system: &str,
        prompt: &str,
        session: Option<&str>,
    ) -> helper::Reply {
        let agent = if name == "codex" {
            Agent::Codex
        } else {
            Agent::Claude
        };
        let cfg = self.mgr().config();
        let first;
        let prompt = if agent == Agent::Codex && session.is_none() {
            first = format!("{system}\n\n{prompt}");
            &first
        } else {
            prompt
        };
        let mut cmd = agent.command(cfg, Job::Assistant, "", prompt, session);
        if agent == Agent::Claude {
            cmd.args(["--setting-sources", "", "--append-system-prompt", system]);
        }
        helper::run(
            agent,
            cmd,
            Some(&self.inner.mcp),
            RUN_LIMIT,
            |_| {},
            |event| {
                if event["type"] == "item.started" && event["item"]["type"] == "mcp_tool_call" {
                    let item = &event["item"];
                    self.set_progress(describe(
                        item["tool"].as_str().unwrap_or(""),
                        &item["arguments"],
                    ));
                } else if event["type"] == "assistant" {
                    for block in event["message"]["content"].as_array().into_iter().flatten() {
                        if block["type"] == "tool_use" {
                            self.set_progress(describe(
                                block["name"].as_str().unwrap_or(""),
                                &block["input"],
                            ));
                        }
                    }
                }
            },
        )
        .await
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::runner::noop_notifier;
    use crate::serve::ops::routes::tests::{serve_config, Srv};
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

    async fn with_bins(bins: &[(&str, String)]) -> Srv {
        serve_config("false".into(), None, noop_notifier(), |cfg| {
            for (key, bin) in bins {
                match *key {
                    "codex" => cfg.codex = Some(bin.clone()),
                    "claude" => cfg.claude = Some(bin.clone()),
                    _ => unreachable!(),
                }
            }
        })
        .await
    }

    #[tokio::test]
    async fn claude_answers_and_resumes_its_session() {
        let tmp = tempfile::tempdir().unwrap();
        let s = with_bins(&[("claude", fake(tmp.path(), "claude", 0, CLAUDE))]).await;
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
        let s = with_bins(&[
            ("claude", fake(tmp.path(), "claude", 0, CLAUDE)),
            ("codex", fake(tmp.path(), "codex", 0, CODEX)),
        ])
        .await;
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
        let s = with_bins(&[("claude", fake(tmp.path(), "claude", 2, CLAUDE))]).await;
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
        let s = with_bins(&[("claude", "/nonexistent/claude".into())]).await;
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
