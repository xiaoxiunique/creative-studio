//! One LLM call in JSON mode, used by the hot-news judge and ops tests.

use crate::config::CreationConfig;
use crate::serve::creation::{
    agent::{Agent, Job},
    helper,
};
use serde_json::json;
use std::time::Duration;

fn deepseek_api_key() -> String {
    std::env::var("AGENT_MONITOR_DEEPSEEK_API_KEY")
        .or_else(|_| std::env::var("DEEPSEEK_API_KEY"))
        .unwrap_or_default()
}

fn deepseek_base_url() -> String {
    std::env::var("AGENT_MONITOR_DEEPSEEK_BASE_URL")
        .or_else(|_| std::env::var("DEEPSEEK_BASE_URL"))
        .unwrap_or_else(|_| "https://api.deepseek.com".to_string())
}

fn deepseek_model() -> String {
    std::env::var("AGENT_MONITOR_DEEPSEEK_MODEL")
        .or_else(|_| std::env::var("DEEPSEEK_MODEL"))
        .unwrap_or_else(|_| "deepseek-v4-flash".to_string())
}

/// Preserve an explicitly configured DeepSeek connection. With a public
/// CLI selected, a library needs no second model key for the radar.
pub(crate) async fn judge_json(
    cfg: &CreationConfig,
    system: &str,
    user: &str,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    if let Some(model) = llm_via_bp() {
        return via_cli(cfg, system, user, timeout, &model).await;
    }
    if cfg.helper_agent() != Agent::Bp && deepseek_api_key().is_empty() {
        return via_cli(cfg, system, user, timeout, "").await;
    }
    let (system, user) = (system.to_owned(), user.to_owned());
    tokio::task::spawn_blocking(move || deepseek_json(&system, &user, timeout))
        .await
        .map_err(|e| e.to_string())?
}

async fn via_cli(
    cfg: &CreationConfig,
    system: &str,
    user: &str,
    timeout: Duration,
    model: &str,
) -> Result<serde_json::Value, String> {
    let agent = cfg.helper_agent();
    if agent == Agent::Bp {
        let (bin, system, user, model) = (
            cfg.bp.clone(),
            system.to_owned(),
            user.to_owned(),
            model.to_owned(),
        );
        return tokio::task::spawn_blocking(move || bp_json(&bin, &system, &user, timeout, &model))
            .await
            .map_err(|e| e.to_string())?;
    }
    let prompt = format!("{system}\n\n{user}");
    let mut cmd = agent.command(cfg, Job::Text, &cfg.model, &prompt, None);
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    cmd.current_dir(dir.path());
    let reply = helper::run(agent, cmd, None, timeout, |_| {}, |_| {}).await;
    if let Some(error) = reply.error {
        return Err(error);
    }
    lenient_json(&reply.text).ok_or_else(|| format!("{} 未返回热点判断 JSON", agent.label()))
}

fn deepseek_json(system: &str, user: &str, timeout: Duration) -> Result<serde_json::Value, String> {
    let api_key = deepseek_api_key();
    if api_key.is_empty() {
        return Err("DeepSeek API key is not configured".to_string());
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|error| error.to_string())?;
    let body = json!({
        "model": deepseek_model(),
        "response_format": { "type": "json_object" },
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    });
    let response = client
        .post(format!(
            "{}/chat/completions",
            deepseek_base_url().trim_end_matches('/')
        ))
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("DeepSeek HTTP {}", response.status()));
    }
    let value = response
        .json::<serde_json::Value>()
        .map_err(|error| error.to_string())?;
    let content = value
        .get("choices")
        .and_then(|choices| choices.as_array())
        .and_then(|choices| choices.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_str())
        .ok_or_else(|| "DeepSeek returned empty content".to_string())?;
    lenient_json(content).ok_or_else(|| {
        let head: String = content.chars().take(60).collect();
        format!("model did not return JSON: {head:?}")
    })
}

/// `provider/model` to ask through bp instead of calling DeepSeek directly
/// (`AGENT_MONITOR_LLM_VIA_BP`, e.g. `go1/deepseek-v4.1-flash`).
fn llm_via_bp() -> Option<String> {
    std::env::var("AGENT_MONITOR_LLM_VIA_BP")
        .ok()
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
}

/// One headless bp turn as a plain completion: `system` replaces bp's prompt,
/// no tools, no session recorded, one sampling step. Its stdout is the reply.
fn bp_json(
    bin: &str,
    system: &str,
    user: &str,
    timeout: Duration,
    model: &str,
) -> Result<serde_json::Value, String> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    let mut prompt = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    prompt
        .write_all(system.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut child = Command::new(bin)
        .args(["-p", user, "--model", model, "--no-tools", "--no-session"])
        .args(["--thinking", "off", "--max-steps", "1", "--system-file"])
        .arg(prompt.path())
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not run {bin}: {e}"))?;
    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "bp ({model}) took longer than {}s",
                timeout.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    if !status.success() {
        let mut err = String::new();
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut err);
        }
        let head: String = err.trim().chars().take(160).collect();
        return Err(format!("bp ({model}) failed: {status} {head}"));
    }
    lenient_json(&out).ok_or_else(|| {
        let head: String = out.trim().chars().take(60).collect();
        format!("bp ({model}) did not return JSON: {head:?}")
    })
}

/// The JSON object in a model's reply. Relays that serve DeepSeek don't all
/// honour `response_format`, so the object may come wrapped in a ```json
/// fence or with a sentence around it.
pub(crate) fn lenient_json(content: &str) -> Option<serde_json::Value> {
    let trimmed = content.trim();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return value.is_object().then_some(value);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    (start < end)
        .then(|| serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]).ok())
        .flatten()
        .filter(|value| value.is_object())
}

#[cfg(test)]
mod lenient_json_tests {
    use super::lenient_json;

    #[tokio::test]
    async fn cli_judge_respects_the_library_and_keeps_legacy_flags() {
        use super::*;
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let mut cfg = crate::config::parse_config("[creation]\nroot = '/tmp'")
            .unwrap()
            .creation
            .unwrap();
        for (agent, reply) in [
            (Agent::Bp, r#"{"events":[]}"#),
            (
                Agent::Claude,
                r#"{"type":"result","result":"{\"events\":[]}"}"#,
            ),
            (
                Agent::Codex,
                r#"{"type":"item.completed","item":{"type":"agent_message","text":"{\"events\":[]}"}}"#,
            ),
        ] {
            let path = tmp.path().join(agent.name());
            fs::write(
                &path,
                format!(
                    "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$0.args\"\nprintf '%s\\n' '{reply}'\n"
                ),
            )
            .unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            let bin = path.display().to_string();
            match agent {
                Agent::Bp => cfg.bp = bin,
                Agent::Claude => cfg.claude = Some(bin),
                Agent::Codex => cfg.codex = Some(bin),
                _ => unreachable!(),
            }
        }
        for selected in [
            Some(Agent::Codex),
            Some(Agent::Claude),
            None,
            Some(Agent::Bp),
        ] {
            cfg.agent = selected;
            let value = via_cli(
                &cfg,
                "只给 JSON",
                "新闻",
                Duration::from_secs(5),
                "private/model",
            )
            .await
            .unwrap();
            assert_eq!(value, json!({"events":[]}));
            let log = tmp
                .path()
                .join(format!("{}.args", cfg.helper_agent().name()));
            let args = fs::read_to_string(log).unwrap();
            if cfg.helper_agent() == Agent::Bp {
                assert!(args.contains("--model\nprivate/model\n--no-tools\n--no-session"));
                assert!(args.contains("--system-file"));
            } else {
                assert!(args.contains("只给 JSON") && args.contains("新闻"));
                assert!(!args.contains("private/model"));
                assert!(!tmp.path().join("bp.args").exists());
            }
        }
    }

    #[test]
    fn finds_the_object_in_fences_and_prose() {
        let want = serde_json::json!({ "title": "排查 rmux 黑屏" });
        assert_eq!(
            lenient_json(r#"{"title":"排查 rmux 黑屏"}"#),
            Some(want.clone())
        );
        assert_eq!(
            lenient_json("```json\n{\"title\": \"排查 rmux 黑屏\"}\n```"),
            Some(want.clone())
        );
        assert_eq!(
            lenient_json("好的：{\"title\":\"排查 rmux 黑屏\"} 希望有帮助"),
            Some(want)
        );
        assert_eq!(lenient_json("这个码有可能有问题"), None);
        assert_eq!(lenient_json("[1, 2]"), None);
    }
}
