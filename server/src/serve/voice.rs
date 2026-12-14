use std::{collections::HashMap, env, path::PathBuf};

use axum::{
    extract::{ws::Message, ws::WebSocket, ws::WebSocketUpgrade, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
};

use super::server::{is_authed, AppState};

pub async fn websocket(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    if !is_authed(&state, &headers, &query) {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    ws.on_upgrade(|socket| async move { handle(socket).await })
        .into_response()
}

fn relay_command() -> Result<(PathBuf, PathBuf), String> {
    let script = env::var_os("TYPELESS_VOICE_RELAY_SCRIPT")
        .map(PathBuf::from)
        .ok_or_else(|| "TYPELESS_VOICE_RELAY_SCRIPT is not configured".to_string())?;
    let python = env::var_os("TYPELESS_VOICE_RELAY_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("python3"));
    Ok((python, script))
}

fn credential_file() -> Option<PathBuf> {
    env::var_os("TYPELESS_CREDENTIAL_FILE").map(PathBuf::from)
}

fn spawn_relay() -> Result<(Child, ChildStdin, BufReader<tokio::process::ChildStdout>), String> {
    let (python, script) = relay_command()?;
    let mut command = Command::new(python);
    command
        .arg(script)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit());
    if let Some(path) = credential_file() {
        let contents = std::fs::read_to_string(path)
            .map_err(|error| format!("read Typeless credentials: {error}"))?;
        let values: Value = serde_json::from_str(&contents)
            .map_err(|error| format!("parse Typeless credentials: {error}"))?;
        for (field, variable) in [
            ("access_token", "TYPELESS_ACCESS_TOKEN"),
            ("refresh_token", "TYPELESS_REFRESH_TOKEN"),
            ("user_id", "TYPELESS_USER_ID"),
            ("device_id", "TYPELESS_DEVICE_ID"),
        ] {
            if let Some(value) = values.get(field).and_then(Value::as_str) {
                command.env(variable, value);
            }
        }
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("start Typeless relay: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Typeless relay stdin unavailable".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Typeless relay stdout unavailable".to_string())?;
    Ok((child, stdin, BufReader::new(stdout)))
}

async fn handle(socket: WebSocket) {
    let (mut sender, mut receiver) = socket.split();
    let (mut child, mut stdin, stdout) = match spawn_relay() {
        Ok(value) => value,
        Err(error) => {
            let _ = sender
                .send(Message::Text(
                    json!({"type":"error","message":error}).to_string().into(),
                ))
                .await;
            return;
        }
    };

    let mut ending = false;
    let mut lines = stdout.lines();
    loop {
        tokio::select! {
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
                        if kind == "start" || kind == "end" {
                            if kind == "end" { ending = true; }
                            if stdin.write_all(format!("{}\n", value).as_bytes()).await.is_err() { break; }
                            if stdin.flush().await.is_err() { break; }
                        }
                    }
                    Some(Ok(Message::Binary(data))) => {
                        if ending { continue; }
                        let line = json!({"type":"audio","pcm":base64::engine::general_purpose::STANDARD.encode(data)});
                        if stdin.write_all(format!("{}\n", line).as_bytes()).await.is_err() { break; }
                        if stdin.flush().await.is_err() { break; }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
            output = lines.next_line() => {
                match output {
                    Ok(Some(line)) => {
                        let done = ending && line.contains("\"type\":\"refine_completed\"");
                        if sender.send(Message::Text(line.into())).await.is_err() { break; }
                        if done { break; }
                    }
                    _ => break,
                }
            }
        }
    }
    let _ = stdin.shutdown().await;
    let _ = child.kill().await;
}
