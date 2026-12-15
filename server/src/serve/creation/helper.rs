//! Short-lived and conversational jobs share the production CLI protocols.
//! A credential is passed only to a turn which needs that MCP endpoint.
use super::agent::Agent;
use super::events::{RunParser, Update};
use super::runner::LOST_SESSION;
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

#[derive(Clone)]
pub(crate) struct Mcp {
    pub name: &'static str,
    pub url: String,
    pub token: String,
    pub tools: Vec<&'static str>,
    pub timeout: Duration,
}

impl Mcp {
    fn error(&self) -> String {
        if self.name == "ops" {
            "运营 MCP 工具不可用，请检查拍板服务和 Agent 的 MCP 权限".into()
        } else {
            format!(
                "发布 MCP 工具 {} 不可用，请在「设置 → 给 AI 用」检查服务和工具权限",
                self.tools.join("、")
            )
        }
    }

    /// Both endpoints are stateless. Verify the actual tool list, including
    /// per-platform tools the user may have disabled, before starting a CLI.
    async fn check(&self) -> Result<(), String> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| self.error())?;
        let reply: Value = client
            .post(&self.url)
            .bearer_auth(&self.token)
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}))
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| self.error())?
            .json()
            .await
            .map_err(|_| self.error())?;
        let tools = reply["result"]["tools"]
            .as_array()
            .ok_or_else(|| self.error())?;
        if self
            .tools
            .iter()
            .any(|name| !tools.iter().any(|t| t["name"] == *name))
        {
            return Err(self.error());
        }
        Ok(())
    }

    fn attach(&self, cmd: &mut Command, agent: Agent) {
        let name = self.name;
        let key = format!("SHIZHEN_{}_TOKEN", name.to_uppercase());
        cmd.env(&key, &self.token);
        match agent {
            Agent::Claude => {
                let config = json!({"mcpServers": { (name): {
                    "type":"http", "url": self.url, "timeout": self.timeout.as_millis() as u64,
                    "headers":{"Authorization": format!("Bearer ${{{key}}}")},
                }}});
                cmd.arg("--mcp-config")
                    .arg(config.to_string())
                    .arg("--allowedTools");
                for tool in &self.tools {
                    cmd.arg(format!("mcp__{name}__{tool}"));
                }
            }
            Agent::Codex => {
                for setting in [
                    format!("url={}", json!(self.url)),
                    format!("bearer_token_env_var={}", json!(key)),
                    format!("tool_timeout_sec={}", self.timeout.as_secs()),
                    format!("enabled_tools={}", json!(self.tools)),
                    "required=true".into(),
                    "default_tools_approval_mode=\"approve\"".into(),
                ] {
                    cmd.arg("-c").arg(format!("mcp_servers.{name}.{setting}"));
                }
            }
            _ => unreachable!("only Claude Code and Codex take a per-run MCP config"),
        }
    }

    fn failed(&self, event: &Value) -> bool {
        if matches!(event["type"].as_str(), Some("turn.failed" | "error")) {
            let message = event["error"]["message"]
                .as_str()
                .or_else(|| event["message"].as_str())
                .or_else(|| event["error"].as_str())
                .unwrap_or_default();
            if message.to_lowercase().contains("mcp") {
                return true;
            }
        }
        event["mcp_servers"].as_array().is_some_and(|servers| {
            !servers
                .iter()
                .any(|s| s["name"] == self.name && s["status"] == "connected")
        }) || event["type"] == "result"
            && event["permission_denials"]
                .as_array()
                .is_some_and(|denials| {
                    denials.iter().any(|d| {
                        d["tool_name"]
                            .as_str()
                            .is_some_and(|t| t.starts_with(&format!("mcp__{}__", self.name)))
                    })
                })
    }
}

#[derive(Default)]
pub(crate) struct Reply {
    pub text: String,
    pub session: Option<String>,
    pub ok: bool,
    pub lost_session: bool,
    pub error: Option<String>,
    pub stderr: String,
    pub started: bool,
}

impl Reply {
    pub(crate) fn message(&self) -> String {
        if let Some(error) = &self.error {
            return error.clone();
        }
        match (self.ok, self.text.trim()) {
            (_, t) if !t.is_empty() => t.to_string(),
            (true, _) => "（做完了，没有说话）".into(),
            (false, _) => "这一轮没做成，再说一次试试".into(),
        }
    }

    fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }
}

pub(crate) async fn run(
    agent: Agent,
    mut cmd: Command,
    mcp: Option<&Mcp>,
    limit: Duration,
    started: impl FnOnce(i32),
    mut observe: impl FnMut(&Value),
) -> Reply {
    if let Some(server) = mcp {
        if let Err(error) = server.check().await {
            return Reply::failed(error);
        }
        server.attach(&mut cmd, agent);
    }
    let mut child = match cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .kill_on_drop(true)
        .spawn()
    {
        Ok(child) => child,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Reply::failed(format!(
                "找不到 {}，请先在这台 Mac 上安装并登录",
                agent.name()
            ))
        }
        Err(_) => return Reply::failed(format!("无法启动 {}，请检查命令权限", agent.label())),
    };
    let pgid = child.id().unwrap() as i32;
    started(pgid);
    let mut stderr = child.stderr.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut out = Reply {
        started: true,
        ..Reply::default()
    };
    let mut parser = RunParser::raw();
    let mut mcp_failed = false;
    let mut failed = false;
    let read = async {
        while let Some(line) = lines.next_line().await? {
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            observe(&event);
            mcp_failed |= mcp.is_some_and(|s| s.failed(&event));
            for update in parser.feed_value(&event) {
                match update {
                    Update::Session(id) => out.session = Some(id),
                    Update::Error(_) => failed = true,
                    _ => {}
                }
            }
        }
        child.wait().await
    };
    // Drain stderr concurrently: a full pipe must not block the final reply.
    let mut err = Vec::new();
    let result = tokio::time::timeout(limit, async {
        tokio::join!(read, stderr.read_to_end(&mut err)).0
    })
    .await;
    unsafe { libc::killpg(pgid, libc::SIGKILL) };
    let stderr = String::from_utf8_lossy(&err);
    out.lost_session = LOST_SESSION.iter().any(|s| stderr.contains(s));
    out.text = parser.raw_text();
    out.ok = matches!(result, Ok(Ok(ref status)) if status.success()) && !failed;
    if agent == Agent::Bp {
        out.stderr = stderr.into_owned();
    } else if result.is_err() {
        out.error = Some(format!("{} 运行超时", agent.label()));
    } else if let Some(server) =
        mcp.filter(|_| mcp_failed || !out.ok && stderr.to_lowercase().contains("mcp"))
    {
        out.ok = false;
        out.error = Some(server.error());
    } else if !out.ok {
        out.error = Some(format!(
            "{} 执行失败，请检查登录状态和命令权限",
            agent.label()
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_failures_and_permission_denials_override_an_apparent_reply() {
        let server = Mcp {
            name: "ops",
            url: String::new(),
            token: String::new(),
            tools: vec!["ops_get_plan"],
            timeout: Duration::from_secs(1),
        };
        assert!(server.failed(&json!({"type":"system","subtype":"init","mcp_servers":[{"name":"ops","status":"failed"}]})));
        assert!(server.failed(
            &json!({"type":"result","permission_denials":[{"tool_name":"mcp__ops__ops_get_plan"}]})
        ));
        assert!(server.failed(
            &json!({"type":"turn.failed","error":{"message":"required MCP server failed"}})
        ));
        assert!(!server
            .failed(&json!({"type":"system","mcp_servers":[{"name":"ops","status":"connected"}]})));
        assert!(
            !server.failed(&json!({"type":"result","permission_denials":[{"tool_name":"Bash"}]}))
        );
    }
}
