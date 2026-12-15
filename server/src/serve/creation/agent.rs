//! Production agents use the same project model selection, run state and
//! process group as bp. A reserved ID keeps provider/model names unambiguous.
use super::runner::RunManager;
use crate::config::CreationConfig;
use serde::{Deserialize, Serialize};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use tokio::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
    Bp,
    Agy,
}

pub const AGENTS: [Agent; 4] = [Agent::Claude, Agent::Codex, Agent::Bp, Agent::Agy];

impl Agent {
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Bp => "bp",
            Self::Agy => "agy",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            _ => self.name(),
        }
    }

    pub fn id(self) -> String {
        format!("agent:{}", self.name())
    }

    pub fn from_id(id: &str) -> Option<Self> {
        let name = id.strip_prefix("agent:")?;
        AGENTS.into_iter().find(|agent| agent.name() == name)
    }

    pub fn bin(self, cfg: Option<&CreationConfig>) -> &str {
        let Some(c) = cfg else { return self.name() };
        match self {
            Self::Claude => c.claude.as_deref().unwrap_or("claude"),
            Self::Codex => c.codex.as_deref().unwrap_or("codex"),
            Self::Bp => &c.bp,
            Self::Agy => &c.agy,
        }
    }
}

pub fn installed(bin: &str, path: &str) -> bool {
    let executable = |p: &Path| {
        p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    if Path::new(bin).is_absolute() {
        return executable(Path::new(bin));
    }
    std::env::split_paths(path).any(|p| p.is_absolute() && executable(&p.join(bin)))
}

/// Only production runs can override the library default per project.
/// A legacy configuration can use agy for a video while bp still plans it.
impl CreationConfig {
    pub(crate) fn helper_agent(&self) -> Agent {
        self.agent.unwrap_or(Agent::Bp)
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Job {
    Production,
    Plan,
    Assistant,
    Text,
    Post,
}

impl Agent {
    /// Keep session syntax, CLI output formats and binary lookup in one place.
    /// Auxiliary jobs must not inherit the production build permissions.
    pub(crate) fn command(
        self,
        cfg: &CreationConfig,
        job: Job,
        model: &str,
        prompt: &str,
        session: Option<&str>,
    ) -> Command {
        let mut cmd = Command::new(self.bin(Some(cfg)));
        let write = matches!(job, Job::Production | Job::Plan);
        let once = matches!(job, Job::Text | Job::Post);
        match self {
            Self::Claude => {
                cmd.args([
                    "-p",
                    prompt,
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--strict-mcp-config",
                ])
                .env_remove("CLAUDECODE");
                if write {
                    cmd.args(["--permission-mode", "acceptEdits"]);
                    if job == Job::Production {
                        cmd.args([
                            "--allowedTools",
                            "Bash(./build *)",
                            "Bash(ffprobe *)",
                            "Bash(ffmpeg *)",
                            "Bash(bun run registry)",
                            "Bash(bun run build *)",
                        ]);
                    } else {
                        cmd.args([
                            "--allowedTools",
                            "Read",
                            "Write",
                            "Edit",
                            "Glob",
                            "Grep",
                            "WebSearch",
                            "WebFetch",
                        ]);
                    }
                } else {
                    cmd.args(["--tools", "", "--permission-mode", "dontAsk"]);
                }
                if once {
                    cmd.arg("--no-session-persistence");
                }
                if let Some(id) = session {
                    cmd.args(["--resume", id]);
                }
            }
            Self::Codex => {
                cmd.arg("exec");
                if write {
                    cmd.args(["--sandbox", "workspace-write"]);
                }
                if let Some(id) = session {
                    cmd.args(["resume", id]);
                }
                cmd.args(["--json", "--skip-git-repo-check"]);
                if !write {
                    cmd.args([
                        "-c",
                        "sandbox_mode=\"read-only\"",
                        "--disable",
                        "shell_tool",
                        "-c",
                        "web_search=\"disabled\"",
                    ]);
                }
                if once {
                    cmd.args(["--ephemeral", "--ignore-user-config"]);
                }
                cmd.arg(prompt);
            }
            Self::Agy => {
                cmd.args(["-p", prompt, "--output-format", "stream-json"]);
                if let Some(m) = model.strip_prefix("agy/").filter(|m| !m.is_empty()) {
                    cmd.args(["--model", m]);
                }
                if job == Job::Production {
                    cmd.arg("--dangerously-skip-permissions");
                } else {
                    cmd.args([
                        "--sandbox",
                        "--mode",
                        if write { "accept-edits" } else { "plan" },
                    ]);
                }
                if let Some(id) = session {
                    cmd.args(["--conversation", id]);
                }
            }
            Self::Bp => {
                cmd.args(["-p", prompt, "--json", "--cwd"]).arg(&cfg.root);
                if !model.trim().is_empty() {
                    cmd.args(["--model", model]);
                }
                if let Some(id) = session {
                    cmd.args(["--resume", id]);
                }
                if once {
                    cmd.arg("--no-session");
                }
                if job == Job::Text {
                    cmd.arg("--no-tools");
                }
            }
        }
        if cfg.agent.is_some() || self != Self::Bp && self != Self::Agy {
            cmd.env("PATH", crate::config::search_path());
        }
        cmd.current_dir(&cfg.root);
        cmd
    }
}

impl RunManager {
    pub(crate) fn config(&self) -> &CreationConfig {
        &self.inner.cfg
    }

    pub(super) fn production_command(
        &self,
        choice: Option<&str>,
        prompt: &str,
        session: Option<&str>,
    ) -> (Agent, Command) {
        let cfg = self.config();
        let selected = choice.and_then(Agent::from_id);
        let model = choice.filter(|_| selected.is_none()).unwrap_or(&cfg.model);
        let agent = selected.unwrap_or(if model.starts_with("agy/") {
            Agent::Agy
        } else {
            Agent::Bp
        });
        let model = if agent == Agent::Bp && model.starts_with("agy/") {
            ""
        } else {
            model
        };
        let mut cmd = agent.command(cfg, Job::Production, model, prompt, session);
        if selected.is_some() && cfg.agent.is_none() {
            cmd.env("PATH", crate::config::search_path());
        }
        (agent, cmd)
    }
}
