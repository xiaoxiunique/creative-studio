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

impl RunManager {
    pub(super) fn production_command(
        &self,
        choice: Option<&str>,
        prompt: &str,
        session: Option<&str>,
    ) -> (Agent, Command) {
        let cfg = &self.inner.cfg;
        let selected = choice.and_then(Agent::from_id);
        let model = choice.filter(|_| selected.is_none()).unwrap_or(&cfg.model);
        let agent = selected.unwrap_or_else(|| {
            if model.starts_with("agy/") {
                Agent::Agy
            } else {
                Agent::Bp
            }
        });
        let mut cmd = Command::new(agent.bin(Some(cfg)));
        match agent {
            Agent::Claude => {
                cmd.args([
                    "-p",
                    prompt,
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--strict-mcp-config",
                    "--permission-mode",
                    "acceptEdits",
                    "--allowedTools",
                    "Bash(./build *)",
                    "Bash(ffprobe *)",
                    "Bash(ffmpeg *)",
                    "Bash(bun run registry)",
                    "Bash(bun run build *)",
                ])
                .env_remove("CLAUDECODE");
                if let Some(id) = session {
                    cmd.args(["--resume", id]);
                }
            }
            Agent::Codex => {
                cmd.args(["exec", "--sandbox", "workspace-write"]);
                if let Some(id) = session {
                    cmd.args(["resume", id]);
                }
                cmd.args(["--json", "--skip-git-repo-check", prompt]);
            }
            Agent::Agy => {
                cmd.args(["-p", prompt, "--output-format", "stream-json"]);
                if let Some(m) = model.strip_prefix("agy/").filter(|m| !m.is_empty()) {
                    cmd.args(["--model", m]);
                }
                cmd.arg("--dangerously-skip-permissions");
                if let Some(id) = session {
                    cmd.args(["--conversation", id]);
                }
            }
            Agent::Bp => {
                cmd = self.bp_command(
                    prompt,
                    Some(if model.starts_with("agy/") { "" } else { model }),
                );
                if let Some(id) = session {
                    cmd.args(["--resume", id]);
                }
            }
        }
        if cfg.agent.is_some() || selected.is_some() {
            cmd.env("PATH", crate::config::search_path());
        }
        (agent, cmd)
    }
}
