// Exercise the production router and startup in a separate process so neither
// HOME nor the creation/ops singletons leak into another test.
use reqwest::{blocking::Client, Method, StatusCode};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn demo_is_read_only_even_with_a_clock_runner_and_mcp_configured() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let mcp = TcpListener::bind("127.0.0.1:0").unwrap();
    mcp.set_nonblocking(true).unwrap();
    for dir in [
        "bin",
        ".config/amux/creation",
        "creation",
        "ops",
        "projects/demo/test/builds/v001",
        "operations/test",
    ] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    for tool in [
        "bp", "agy", "claude", "codex", "bun", "ffprobe", "ffmpeg", "pgrep",
    ] {
        let path = root.join("bin").join(tool);
        fs::write(
            &path,
            "#!/bin/sh\necho \"$0\" >> \"$HOME/spawned\"\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::write(root.join(".config/amux/creation/private.json"), "{}").unwrap();
    fs::write(
        root.join("config.toml"),
        format!(
            r#"
[creation]
root = "."
shushu_token = "test-only"
shushu_url = "http://{}/mcp/xiaohongshu"
[ops]
enabled = true
[demo]
enabled = true
[demo.followers]
sample = [10, 15]
"#,
            mcp.local_addr().unwrap()
        ),
    )
    .unwrap();
    let plan = r#"name = "test"
product = "测试"
accounts = [{platform = "douyin", accountId = "sample", nickname = "演示账号"}]
"#;
    let plan_path = root.join("operations/test/plan.toml");
    fs::write(&plan_path, plan).unwrap();
    let project = root.join("creation/test.json");
    let record = r#"{"tags":["样片"],"publications":[]}"#;
    fs::write(&project, record).unwrap();
    fs::write(
        root.join("projects/demo/test/builds/v001/manifest.json"),
        "{}",
    )
    .unwrap();
    let schedule = root.join("ops/test.json");
    let items = r#"{"items":{"item":{"id":"item","date":"2026-12-15","slot":1,"topic":"样片","status":"review","project":"test"}}}"#;
    fs::write(&schedule, items).unwrap();

    let mut server = Server(
        Command::new(env!("CARGO_BIN_EXE_shizhen-server"))
            .args(["serve", "--host", "127.0.0.1", "--port", "0"])
            .current_dir(root)
            .env_clear()
            .env("PATH", root.join("bin"))
            .env("HOME", root)
            .env("SHIZHEN_CONFIG_DIR", root)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut output = BufReader::new(server.0.stdout.take().unwrap());
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    let url = line
        .trim()
        .strip_prefix("shizhen-server demo listening on ")
        .unwrap();
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();
    let token = fs::read_to_string(root.join("token")).unwrap();
    let get = |path: &str| {
        client
            .get(format!("{url}{path}"))
            .bearer_auth(&token)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .unwrap()
    };
    assert_eq!(
        get("/api/creation/projects")["projects"][0]["tags"][0],
        "样片"
    );
    assert_eq!(
        get("/api/creation/publish/accounts")["accounts"][0]["nickname"],
        "演示账号"
    );
    for mode in ["open", "refresh"] {
        let board = get(&format!("/api/ops/plans/test?metrics={mode}"));
        assert_eq!(board["items"][0]["latestVersion"], "v001");
        let stats = &board["stats"]["douyin"];
        assert_eq!(stats["loading"], false);
        assert_eq!(stats["followersDelta30d"], 5);
    }
    assert_eq!(get("/api/ops/comments")["counting"], false);
    for (method, path) in [
        ("POST", "/api/setup"),
        ("GET", "/api/setup/agents"),
        ("POST", "/api/creation/projects"),
        ("DELETE", "/api/creation/projects/test"),
        ("POST", "/api/creation/projects/test/messages"),
        ("POST", "/api/creation/projects/test/stop"),
        ("POST", "/api/creation/projects/test/runs/id/retry"),
        ("POST", "/api/creation/projects/test/tags"),
        ("POST", "/api/creation/projects/test/versions/v001/final"),
        (
            "POST",
            "/api/creation/projects/test/versions/v001/publications",
        ),
        (
            "POST",
            "/api/creation/projects/test/publications/id/confirm",
        ),
        ("POST", "/api/creation/uploads"),
        ("POST", "/api/creation/accounts/login"),
        ("POST", "/api/creation/shushu/check_account"),
        ("POST", "/api/ops/tick"),
        ("POST", "/api/ops/plans"),
        ("PUT", "/api/ops/plans/test"),
        ("POST", "/api/ops/plans/test/auto"),
        ("POST", "/api/ops/plans/test/comments/reply"),
        ("POST", "/api/ops/plans/test/messages"),
        ("POST", "/api/ops/plans/test/items/item/confirm"),
        ("POST", "/api/ops/plans/test/items/item/copy"),
        ("POST", "/api/ops/plans/test/items/item/retry"),
        ("POST", "/api/ops/plans/test/items/item/redo"),
        ("POST", "/api/ops/plans/test/items/item/swap"),
        ("POST", "/api/ops/assistant/messages"),
        ("POST", "/api/ops/assistant/reset"),
        ("POST", "/mcp/ops"),
        ("GET", "/api/voice/ws"),
    ] {
        let mut request = client
            .request(method.parse::<Method>().unwrap(), format!("{url}{path}"))
            .bearer_auth(&token);
        if method != "GET" {
            request = request.json(
                &json!({"text":"调整第二段","on":true,"version":"v001","accountId":"sample"}),
            );
        }
        let response = request.send().unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{path}");
        assert_eq!(
            response.json::<Value>().unwrap()["error"],
            "演示环境不执行",
            "{path}"
        );
    }
    assert_eq!(fs::read_to_string(&project).unwrap(), record);
    assert_eq!(fs::read_to_string(&schedule).unwrap(), items);
    assert_eq!(fs::read_to_string(&plan_path).unwrap(), plan);
    assert!(!root.join("creation/private.json").exists());
    assert!(!root.join(".config/shizhen").exists());
    assert!(!root.join("spawned").exists());
    assert_eq!(
        mcp.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
