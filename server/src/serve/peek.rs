//! Peek's history for the phone: the documents agents pushed to the Mac's
//! Peek app (`~/Library/Application Support/Peek`), read-only. Each version
//! is a self-contained snapshot under `items/<id>/v<n>/files/`, so serving
//! those files is enough for the phone to render it.

use crate::serve::server::{is_authed, json_response, AppState};
use axum::{
    body::Body,
    extract::{Path as UrlPath, Query, State},
    http::{header, HeaderMap, Response, StatusCode},
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// Peek's data folder; `AMUX_PEEK_DIR` points elsewhere.
pub fn library_dir() -> PathBuf {
    std::env::var_os("AMUX_PEEK_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_default()
                .join("Library/Application Support/Peek")
        })
}

/// Every item in `library.json`, as Peek wrote it, most recently updated first.
pub fn items(dir: &Path) -> Vec<Value> {
    let Some(mut items) = std::fs::read_to_string(dir.join("library.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("items").and_then(|i| i.as_array()).cloned())
    else {
        return Vec::new();
    };
    items.sort_by(|a, b| {
        let at = |v: &Value| v["updatedAt"].as_str().unwrap_or("").to_string();
        at(b).cmp(&at(a))
    });
    items
}

/// A file of one version's snapshot; `None` when it is missing or the path
/// would leave the snapshot.
pub fn version_file(dir: &Path, id: &str, version: u32, rel: &str) -> Option<PathBuf> {
    let one_part = |s: &str| {
        let mut parts = Path::new(s).components();
        matches!(
            (parts.next(), parts.next()),
            (Some(Component::Normal(_)), None)
        )
    };
    let rel = Path::new(rel);
    if !one_part(id) || rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    let base = dir
        .join("items")
        .join(id)
        .join(format!("v{version}"))
        .join("files")
        .canonicalize()
        .ok()?;
    let file = base.join(rel).canonicalize().ok()?;
    (file.starts_with(&base) && file.is_file()).then_some(file)
}

const MARKDOWN_STYLE: &str = "body{font:16px/1.65 -apple-system,'PingFang SC',sans-serif;max-width:760px;margin:0 auto;padding:20px 18px 48px;color:#1d1d1f;background:#fff}
@media (prefers-color-scheme:dark){body{color:#e8e8ed;background:#1c1c1e}code,pre{background:#2c2c2e!important}th,td{border-color:#3a3a3c!important}a{color:#6ab0ff}}
h1,h2,h3{line-height:1.3;margin:1.4em 0 .5em}h1{font-size:1.6em}h2{font-size:1.3em}
code{font:13px ui-monospace,Menlo,monospace;background:#f2f2f5;border-radius:4px;padding:1px 4px}
pre{background:#f2f2f5;border-radius:8px;padding:12px;overflow-x:auto}pre code{background:none;padding:0}
table{border-collapse:collapse;display:block;overflow-x:auto;margin:1em 0}th,td{border:1px solid #d2d2d7;padding:6px 10px;text-align:left}
img{max-width:100%}blockquote{margin:1em 0;padding-left:12px;border-left:3px solid #c7c7cc;color:#6e6e73}";

/// Markdown as a page the phone can show as it is.
pub fn markdown_page(title: &str, source: &str) -> String {
    use pulldown_cmark::{html, Options, Parser};
    let mut body = String::new();
    html::push_html(&mut body, Parser::new_ext(source, Options::all()));
    let title = title.replace('&', "&amp;").replace('<', "&lt;");
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title}</title><style>{MARKDOWN_STYLE}</style></head><body>{body}</body></html>"
    )
}

/// What a browser needs to run a snapshot's page and its assets.
pub fn content_type(file: &Path) -> &'static str {
    match file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("md" | "markdown") => "text/markdown; charset=utf-8",
        _ => crate::serve::files::content_type_for(file),
    }
}

fn error(status: StatusCode, message: &str) -> Response<Body> {
    json_response(status, json!({ "error": message }))
}

/// `GET /api/peek/items`: the history, newest first.
pub(crate) async fn api_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let dir = library_dir();
    let installed = dir.join("library.json").is_file();
    let list = tokio::task::spawn_blocking(move || items(&dir))
        .await
        .unwrap_or_default();
    json_response(
        StatusCode::OK,
        json!({ "installed": installed, "items": list }),
    )
}

/// `GET /api/peek/items/{id}/v/{n}/{*path}`: one file of a version's
/// snapshot. `?render=html` turns Markdown into a page.
pub(crate) async fn api_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    UrlPath((id, version, path)): UrlPath<(String, u32, String)>,
) -> Response<Body> {
    if !is_authed(&state, &headers, &query) {
        return error(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let Some(file) = version_file(&library_dir(), &id, version, &path) else {
        return error(StatusCode::NOT_FOUND, "没有这个文件");
    };
    let Ok(bytes) = tokio::fs::read(&file).await else {
        return error(StatusCode::NOT_FOUND, "没有这个文件");
    };
    let markdown = matches!(
        file.extension().and_then(|e| e.to_str()),
        Some("md" | "markdown")
    );
    let (body, kind) = if markdown && query.get("render").map(String::as_str) == Some("html") {
        let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let page = markdown_page(name, &String::from_utf8_lossy(&bytes));
        (page.into_bytes(), "text/html; charset=utf-8")
    } else {
        (bytes, content_type(&file))
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, kind)
        // A version never changes once written.
        .header(header::CACHE_CONTROL, "private, max-age=86400")
        .body(Body::from(body))
        .expect("response builder")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn library() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        fs::write(
            t.path().join("library.json"),
            r#"{"schemaVersion":1,"items":[
              {"id":"pv_old","title":"旧的","updatedAt":"2026-10-29T05:27:52.702Z",
               "project":{"key":"/p","name":"p","path":"/p"},"agent":{"kind":"claude","name":"Claude Code"},
               "versions":[{"number":1,"createdAt":"2026-10-29T05:27:52.702Z","message":"m","files":[{"relPath":"a.md","sourcePath":"/p/a.md","type":"markdown"}]}]},
              {"id":"pv_new","title":"新的","updatedAt":"2026-10-31T05:27:52.702Z",
               "project":{"key":"/q","name":"q","path":"/q"},"agent":{"kind":"bp","name":"bp"},
               "versions":[{"number":1,"createdAt":"2026-10-31T05:27:52.702Z","files":[{"relPath":"x/index.html","sourcePath":"/q/x/index.html","type":"html"}]}]}
            ]}"#,
        )
        .unwrap();
        let v = t.path().join("items/pv_new/v1/files/x");
        fs::create_dir_all(&v).unwrap();
        fs::write(v.join("index.html"), "<p>hi</p>").unwrap();
        fs::write(v.join("style.css"), "p{}").unwrap();
        let m = t.path().join("items/pv_old/v1/files");
        fs::create_dir_all(&m).unwrap();
        fs::write(
            m.join("a.md"),
            "# 标题\n\n| a | b |\n|---|---|\n| 1 | 2 |\n",
        )
        .unwrap();
        fs::write(t.path().join("secret.txt"), "no").unwrap();
        t
    }

    #[test]
    fn items_newest_first() {
        let t = library();
        let items = items(t.path());
        let ids: Vec<&str> = items.iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["pv_new", "pv_old"]);
        assert_eq!(items[0]["agent"]["name"], "bp");
        assert_eq!(items[1]["versions"][0]["message"], "m");
    }

    #[test]
    fn no_library_is_empty() {
        let t = tempfile::tempdir().unwrap();
        assert!(items(&t.path().join("missing")).is_empty());
    }

    #[test]
    fn version_files_resolve_inside_the_snapshot_only() {
        let t = library();
        let f = version_file(t.path(), "pv_new", 1, "x/style.css").unwrap();
        assert!(f.ends_with("items/pv_new/v1/files/x/style.css"));
        assert!(version_file(t.path(), "pv_new", 1, "x/missing.css").is_none());
        assert!(version_file(t.path(), "pv_new", 1, "../../../../secret.txt").is_none());
        assert!(version_file(t.path(), "../pv_new", 1, "x/index.html").is_none());
        assert!(version_file(t.path(), "pv_new", 1, "/etc/hosts").is_none());
        assert!(version_file(t.path(), "pv_new", 2, "x/index.html").is_none());
    }

    #[test]
    fn markdown_renders_to_a_page_with_tables() {
        let html = markdown_page("a.md", "# 标题\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
        assert!(html.contains("<h1>标题</h1>"), "{html}");
        assert!(html.contains("<table>"), "{html}");
        assert!(html.contains("<meta name=\"viewport\""), "{html}");
        assert!(html.contains("<title>a.md</title>"), "{html}");
    }

    #[test]
    fn web_files_get_web_types() {
        assert_eq!(content_type(Path::new("a.css")), "text/css; charset=utf-8");
        assert_eq!(
            content_type(Path::new("a.js")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            content_type(Path::new("a.html")),
            "text/html; charset=utf-8"
        );
        assert_eq!(content_type(Path::new("a.png")), "image/png");
    }
}
