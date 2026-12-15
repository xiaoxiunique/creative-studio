use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// `[creation]`: the video repo the phone's creation mode works on, and the bp
/// that does the work. Absent means creation mode is off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreationConfig {
    pub root: PathBuf,
    /// Missing in legacy libraries, where model / agy prefix alone decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<crate::serve::creation::agent::Agent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude: Option<String>,
    #[serde(default = "default_creation_bp")]
    pub bp: String,
    /// Empty lets bp use its own configured default.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    /// Other models a new project may be made on (`provider/model`, as bp
    /// takes them); the project keeps its model for every later round.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
    /// shushu-desktop's MCP, for publishing results.
    #[serde(default = "crate::serve::creation::shushu::default_url")]
    pub shushu_url: String,
    /// Its token (shushu → MCP 服务); publishing is off without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shushu_token: Option<String>,
    /// An HTTP proxy the video runs fetch footage through
    /// (`http://127.0.0.1:7899`); absent: the Mac's own network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<String>,
    /// Hosts that skip it (the model APIs reached directly): suffixes, as
    /// `no_proxy` takes them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub no_proxy: Vec<String>,
    /// The agy that makes projects on an `agy/<model>` model: bp cannot
    /// reach agy's models, so agy itself runs the round.
    #[serde(default = "default_creation_agy")]
    pub agy: String,
    /// The Codex CLI for the ops assistant; `None`: find it on PATH.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex: Option<String>,
}

/// Directories a Finder-launched app's PATH lacks, where the CLIs live.
fn extra_dirs() -> Vec<String> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut v: Vec<String> = [".local/bin", ".claude/local", ".bun/bin", ".cargo/bin"]
        .iter()
        .map(|d| home.join(d).display().to_string())
        .collect();
    // npm installs run under Node version managers as well.
    if let Ok(versions) = std::fs::read_dir(home.join(".nvm/versions/node")) {
        let mut bins: Vec<_> = versions.flatten().map(|v| v.path().join("bin")).collect();
        bins.sort();
        v.extend(bins.into_iter().rev().map(|p| p.display().to_string()));
    }
    v.extend(["/opt/homebrew/bin".into(), "/usr/local/bin".into()]);
    v
}

pub(crate) fn search_path() -> String {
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

fn default_creation_bp() -> String {
    "bp".into()
}

fn default_creation_agy() -> String {
    "agy".into()
}

/// `[ops]`: the 运营 clock. Off by default: the hub and this server share the
/// same video repo's `operations/`, so only one of them may tick and post.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct OpsConfig {
    #[serde(default)]
    pub enabled: bool,
    /// The plans in `operations/` that are this app's; the hub (薯薯's side)
    /// runs the rest. Missing: every plan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plans: Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct DemoConfig {
    pub enabled: bool,
    /// Fictional follower counts, by account ID: 30 days ago and now.
    pub followers: std::collections::HashMap<String, [i64; 2]>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct ConfigFile {
    pub creation: Option<CreationConfig>,
    pub original_library: Option<PathBuf>,
    pub ops: Option<OpsConfig>,
    pub demo: DemoConfig,
}

pub(crate) fn parse_config(text: &str) -> Result<ConfigFile> {
    let mut cf: ConfigFile = toml::from_str(text).context("invalid shizhen config")?;
    if let Some(c) = &mut cf.creation {
        if let (Ok(rest), Some(home)) = (c.root.strip_prefix("~"), dirs::home_dir()) {
            c.root = home.join(rest);
        }
    }
    Ok(cf)
}

/// The server takes one snapshot so the clock and routes agree on demo mode.
pub fn resolve_config() -> Result<ConfigFile> {
    let Some(path) = config_path().filter(|p| p.exists()) else {
        return Ok(ConfigFile::default());
    };
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    parse_config(&text)
}

fn parse_creation(text: &str) -> Result<Option<CreationConfig>> {
    Ok(parse_config(text)?.creation)
}

/// Add a plan made here to `[ops] plans` in the config file at `path`.
pub fn add_ops_plan(path: &std::path::Path, name: &str) -> Result<()> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut doc: toml::Table = toml::from_str(&text).context("invalid shizhen config")?;
    let ops = doc
        .entry("ops")
        .or_insert_with(|| toml::Value::Table(toml::Table::new()))
        .as_table_mut()
        .context("[ops] is not a table")?;
    let plans = ops
        .entry("plans")
        .or_insert_with(|| toml::Value::Array(Vec::new()))
        .as_array_mut()
        .context("[ops] plans is not a list")?;
    if !plans.iter().any(|v| v.as_str() == Some(name)) {
        plans.push(toml::Value::String(name.into()));
    }
    write_private(path, toml::to_string_pretty(&doc)?.as_bytes())?;
    Ok(())
}

/// The 拍板 config directory: `SHIZHEN_CONFIG_DIR` when set, else
/// `~/.config/shizhen`. Nothing here shares state with `~/.config/amux`.
pub fn config_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("SHIZHEN_CONFIG_DIR") {
        if !dir.is_empty() {
            return Some(PathBuf::from(dir));
        }
    }
    dirs::home_dir().map(|h| h.join(".config").join("shizhen"))
}

/// Default config path: `<config_dir>/config.toml`.
pub fn config_path() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("config.toml"))
}

/// Variables from `<config_dir>/env` (`export KEY=value` lines), for the ones
/// not already set. Kept in a file so the bundled app can carry keys the
/// shell has.
pub fn load_env_file() {
    let Some(path) = config_dir().map(|d| d.join("env")) else {
        return;
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    for (key, value) in parse_env_file(&text) {
        if std::env::var_os(&key).is_none() {
            // Single-threaded here: `main` calls this before any thread starts.
            std::env::set_var(key, value);
        }
    }
}

/// `KEY=value` pairs from shell-style lines: optional `export `, optional
/// quotes; comments, blank lines and anything else skipped.
pub fn parse_env_file(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            let line = line.strip_prefix("export ").unwrap_or(line).trim();
            if line.starts_with('#') {
                return None;
            }
            let (key, value) = line.split_once('=')?;
            let key = key.trim();
            if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return None;
            }
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
                .unwrap_or(value);
            Some((key.to_string(), value.to_string()))
        })
        .collect()
}

/// The shushu MCP endpoint this server talks to by default.
pub const SHUSHU_URL: &str = "http://127.0.0.1:8811/mcp/xiaohongshu";

/// Read the 拍板 Mac App's MCP token from its SQLite kv table, read-only.
/// Returns `None` when the app or its database isn't there yet.
fn shizhen_mcp() -> Option<(String, String)> {
    let dir = std::env::var_os("SHIZHEN_USER_DATA")
        .map(PathBuf::from)
        .or_else(|| Some(dirs::home_dir()?.join("Library/Application Support/shizhen-mac")))?;
    read_mcp(&dir.join("shizhen.sqlite"))
}

fn read_mcp(path: &std::path::Path) -> Option<(String, String)> {
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let value: String = conn
        .query_row("SELECT value FROM kv WHERE key = 'mcp_config'", [], |row| {
            row.get(0)
        })
        .ok()?;
    let config: serde_json::Value = serde_json::from_str(&value).ok()?;
    if config.get("isEnabled").and_then(|v| v.as_bool()) == Some(false) {
        return None;
    }
    let port = config.get("port").and_then(|n| n.as_u64()).unwrap_or(8811);
    let url = format!("http://127.0.0.1:{port}/mcp/xiaohongshu");
    config
        .get("token")
        .and_then(|t| t.as_str())
        .filter(|t| !t.is_empty())
        .map(|token| (url, token.to_string()))
}

impl CreationConfig {
    /// A wizard-created library follows the local app's key and port even
    /// after rotation. Never attach this key to a custom MCP endpoint.
    pub fn publishing_mcp(&self) -> Option<(String, String)> {
        if let Some(token) = &self.shushu_token {
            return (!token.is_empty()).then(|| (self.shushu_url.clone(), token.clone()));
        }
        if self.agent.is_some() && self.shushu_url == SHUSHU_URL {
            return shizhen_mcp();
        }
        None
    }
}

fn amux_creation() -> Option<CreationConfig> {
    let path = dirs::home_dir()?.join(".config/amux/config.toml");
    let text = std::fs::read_to_string(path).ok()?;
    parse_creation(&text).ok().flatten()
}

/// First run: write `<config_dir>/config.toml` when it doesn't exist yet.
/// Copies the `[creation]` fields from the hub's config (read-only), points
/// shushu at the 拍板 Mac App's MCP, and keeps the 运营 clock off.
pub fn ensure_config() -> Result<()> {
    let Some(dir) = config_dir() else {
        return Ok(());
    };
    std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
    let path = dir.join("config.toml");
    if path.exists() {
        return Ok(());
    }

    let mut creation = amux_creation();
    if let Some(c) = creation.as_mut() {
        c.shushu_url = SHUSHU_URL.to_string();
        c.shushu_token = shizhen_mcp().map(|(_, token)| token);
    }
    #[derive(Serialize)]
    struct Out {
        #[serde(skip_serializing_if = "Option::is_none")]
        creation: Option<CreationConfig>,
        ops: OpsConfig,
    }
    let text = toml::to_string_pretty(&Out {
        creation,
        ops: OpsConfig::default(),
    })
    .context("serializing config")?;
    write_private(&path, text.as_bytes()).with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}

/// The auth token file in the new config directory.
fn token_path() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("token"))
}

/// Read the token, generating and saving one on first use. Never logged.
pub fn resolve_token(cli: Option<&str>) -> Result<String> {
    if let Some(token) = cli.map(str::trim).filter(|t| !t.is_empty()) {
        return Ok(token.to_string());
    }
    let Some(path) = token_path() else {
        return Ok(String::new());
    };
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let token = existing.trim().to_string();
        if !token.is_empty() {
            return Ok(token);
        }
    }
    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes).map_err(|e| anyhow::anyhow!("generating token: {e}"))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("creating {}", parent.display()))?;
    }
    write_private(&path, token.as_bytes())
        .with_context(|| format!("writing {}", path.display()))?;
    Ok(token)
}

fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_mcp_follows_the_apps_port_and_rotated_key_without_rewriting_the_library() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shizhen.sqlite");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute("CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT)", [])
            .unwrap();
        for (port, key) in [(16001, "first"), (16002, "next")] {
            let value = serde_json::json!({"port":port,"token":key,"isEnabled":true}).to_string();
            db.execute("INSERT OR REPLACE INTO kv VALUES('mcp_config', ?)", [value])
                .unwrap();
            assert_eq!(
                read_mcp(&path),
                Some((
                    format!("http://127.0.0.1:{port}/mcp/xiaohongshu"),
                    key.to_string()
                ))
            );
        }
        let mut cfg = parse_creation(
            "[creation]\nroot='/tmp'\nagent='codex'\nshushu_url='https://example.invalid'",
        )
        .unwrap()
        .unwrap();
        assert!(cfg.publishing_mcp().is_none());
        cfg.shushu_token = Some("explicit".into());
        assert_eq!(cfg.publishing_mcp().unwrap().1, "explicit");
    }

    #[test]
    fn reads_export_lines_and_skips_the_rest() {
        let text = "# comment\nexport A_KEY=abc\nB=\"quoted value\"\nC='single'\n\nnot a line\nbad-key=1\n";
        assert_eq!(
            parse_env_file(text),
            vec![
                ("A_KEY".to_string(), "abc".to_string()),
                ("B".to_string(), "quoted value".to_string()),
                ("C".to_string(), "single".to_string()),
            ]
        );
    }

    #[test]
    fn creation_uses_bps_own_model_by_default() {
        let c = parse_creation("[creation]\nroot = \"/tmp/video\"\n")
            .unwrap()
            .unwrap();
        assert_eq!(c.root, PathBuf::from("/tmp/video"));
        assert_eq!(c.bp, "bp");
        assert!(c.model.is_empty());
    }

    #[test]
    fn creation_absent_is_none() {
        let toml = "[ops]\nenabled = false\n";
        assert!(parse_creation(toml).unwrap().is_none());
    }

    #[test]
    fn creation_expands_tilde() {
        let c = parse_creation("[creation]\nroot = \"~/v\"\nmodel = \"m/x\"\n")
            .unwrap()
            .unwrap();
        assert_eq!(c.root, dirs::home_dir().unwrap().join("v"));
        assert_eq!(c.model, "m/x");
    }

    #[test]
    fn ops_clock_defaults_off() {
        assert!(!OpsConfig::default().enabled);
        let toml: ConfigFile = toml::from_str("[ops]\n").unwrap();
        assert!(!toml.ops.unwrap().enabled);
        let toml: ConfigFile = toml::from_str("[ops]\nenabled = true\n").unwrap();
        assert!(toml.ops.unwrap().enabled);
    }

    #[test]
    fn a_plan_made_here_joins_the_list_once_and_the_rest_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("config.toml");
        std::fs::write(&path, "[creation]\nroot = \"/v\"\nbp = \"bp\"\n\n[ops]\nenabled = false\nplans = [\"quanzhanshuo\"]\n").unwrap();
        add_ops_plan(&path, "new-topic").unwrap();
        add_ops_plan(&path, "new-topic").unwrap();
        let cf: ConfigFile = toml::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let ops = cf.ops.unwrap();
        assert_eq!(ops.plans.unwrap(), ["quanzhanshuo", "new-topic"]);
        assert!(!ops.enabled);
        assert_eq!(cf.creation.unwrap().bp, "bp");
    }
}
