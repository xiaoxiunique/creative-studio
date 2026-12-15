// Run the real server with an isolated HOME and only fake agents on PATH.
use reqwest::{blocking::Client, StatusCode};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader};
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
fn wizard_requires_auth_preserves_settings_and_switches_libraries_live() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let bin = home.join("bin");
    let empty = home.join("新作品 库");
    let other = home.join("existing library");
    let config = home.join("config.toml");
    for dir in [&bin, &empty, &other] {
        fs::create_dir(dir).unwrap();
    }
    fs::write(
        &config,
        "# keep\n[ops]\nenabled = false\n[extra]\nnotes = 'hello'\n",
    )
    .unwrap();
    fs::write(other.join("AGENTS.md"), "private rules").unwrap();
    for (name, response) in [
        ("claude", r#"{"loggedIn":false}"#),
        ("codex", "Logged in using ChatGPT"),
        ("bp", "provider/model"),
        ("agy", r#"{"quota":12}"#),
    ] {
        let path = bin.join(name);
        fs::write(
            &path,
            format!("#!/bin/sh\necho called >> {name}.calls\nprintf '%s\\n' '{response}'\n"),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let mut server = Server(
        Command::new(env!("CARGO_BIN_EXE_shizhen-server"))
            .args(["serve", "--host", "127.0.0.1", "--port", "0"])
            .env_clear()
            .env("HOME", home)
            .env("SHIZHEN_CONFIG_DIR", home)
            .env("PATH", &bin)
            .current_dir(home)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut output = BufReader::new(server.0.stdout.take().unwrap());
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    let url = line
        .trim()
        .strip_prefix("shizhen-server listening on ")
        .unwrap();
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let token = fs::read_to_string(home.join("token")).unwrap();
    let get = |path: &str| -> Value {
        client
            .get(format!("{url}{path}"))
            .bearer_auth(&token)
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .unwrap()
    };
    let setup = format!("{url}/api/setup");
    let save = |root: &std::path::Path, agent: &str| {
        client
            .post(&setup)
            .bearer_auth(&token)
            .json(&json!({"root":root,"agent":agent}))
            .send()
            .unwrap()
    };
    assert_eq!(client.get(&setup).send().unwrap().status(), 401);
    assert_eq!(
        client
            .post(&setup)
            .json(&json!({"root":empty,"agent":"codex"}))
            .send()
            .unwrap()
            .status(),
        401
    );
    assert!(get("/api/setup")["root"].is_null());
    let agents = get("/api/setup/agents");
    assert_eq!(agents["agents"][0]["status"], "signedOut");
    assert_eq!(agents["agents"][1]["status"], "ready");
    assert_eq!(agents["agents"][2]["status"], "unknown");
    assert!(!home.join("bp.calls").exists());
    assert_eq!(agents["agents"][3]["status"], "ready");
    assert_eq!(save(&other, "codex").status(), StatusCode::BAD_REQUEST);
    assert!(!other.join("projects").exists());
    assert_eq!(save(&empty, "bogus").status(), 422);
    assert_eq!(fs::read_dir(&empty).unwrap().count(), 0);
    assert_eq!(save(&empty, "codex").status(), 200);
    assert!(empty.join("projects").is_dir());
    assert_ne!(
        fs::metadata(empty.join("build"))
            .unwrap()
            .permissions()
            .mode()
            & 0o100,
        0
    );
    assert!(empty.join("paiban-render.js").exists());
    assert_eq!(get("/api/creation/voices")["voices"][0]["id"], "tingting");
    assert_eq!(get("/api/creation/projects")["projects"], json!([]));
    assert_eq!(get("/api/ops/plans")["plans"], json!([]));
    assert_eq!(
        get("/api/creation/models")["models"][0]["label"],
        "默认（Codex）"
    );
    assert_eq!(get("/api/setup")["agent"], "codex");
    assert_eq!(get("/api/setup/agents")["agents"][2]["status"], "unknown");
    assert!(!home.join("bp.calls").exists());
    let contents = fs::read_to_string(&config).unwrap();
    assert!(contents.contains("# keep") && contents.contains("notes = 'hello'"));
    assert_eq!(
        fs::metadata(&config).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!contents.contains(&token));
    fs::create_dir_all(other.join("projects/demo/same")).unwrap();
    fs::create_dir_all(empty.join("projects/demo/same")).unwrap();
    fs::create_dir_all(other.join("operations/test")).unwrap();
    fs::write(other.join("operations/test/plan.toml"), "name = 'test'").unwrap();
    let tags = |tag: &str| {
        client
            .post(format!("{url}/api/creation/projects/same/tags"))
            .bearer_auth(&token)
            .json(&json!({"tags":[tag]}))
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
    };
    tags("first");
    assert_eq!(save(&other, "claude").status(), 200);
    assert!(!other.join("build").exists());
    assert_eq!(
        fs::read_to_string(other.join("AGENTS.md")).unwrap(),
        "private rules"
    );
    assert_eq!(
        get("/api/creation/projects")["projects"][0]["tags"],
        json!([])
    );
    assert_eq!(get("/api/ops/plans")["plans"][0]["plan"]["name"], "test");
    // The new agents only need access within the library. The fake Claude
    // can read the requested grab from there, including a path with spaces.
    fs::write(bin.join("claude"), r#"#!/bin/sh
for file in "$PWD"/.cr/uploads/*.jpg; do
  case "$*" in
    *"$file"*) test -s "$file" && printf '%s\n' '{"type":"result","is_error":false,"result":"读到了引用画面"}';;
  esac
done
"#).unwrap();
    let messages = "/api/creation/projects/same/messages";
    client.post(format!("{url}{messages}")).bearer_auth(&token)
        .json(&json!({"text":"改标题","quotes":[{"kind":"frame","at":12.3,"image":"data:image/jpeg;base64,/9j/4AAQ"}]}))
        .send().unwrap().error_for_status().unwrap();
    for _ in 0..100 {
        if get(messages)["runs"][0]["status"] == "replied" {
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    assert_eq!(get(messages)["runs"][0]["reply"], "读到了引用画面");
    tags("second");
    assert_eq!(save(&empty, "codex").status(), 200);
    assert_eq!(
        get("/api/creation/projects")["projects"][0]["tags"],
        json!(["first"])
    );
    assert_eq!(get("/api/ops/plans")["plans"], json!([]));
    assert!(fs::read_to_string(&config)
        .unwrap()
        .contains("enabled = false"));
}
