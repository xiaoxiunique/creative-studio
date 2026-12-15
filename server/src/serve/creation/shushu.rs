//! shushu-desktop's MCP (`[creation] shushu_url`), spoken directly for the
//! read side of publishing: which accounts there are, whether a post really
//! went out, and the publish call itself for 运营 posts (bp is only the
//! fallback for chat publishing).

use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

pub(crate) const MCP_SETUP: &str = "发布 MCP 未配置，请在 Mac 的「设置 → 给 AI 用」开启服务。手动配置作品库时请检查 shushu_token";

/// shushu's per-platform endpoint: shared tools plus Xiaohongshu's.
pub fn default_url() -> String {
    "http://127.0.0.1:8811/mcp/xiaohongshu".into()
}

/// The configured endpoint moved to `platform`'s: its tools are only there.
pub fn endpoint(url: &str, platform: &str) -> String {
    match url.trim_end_matches('/').rsplit_once("/mcp/") {
        Some((base, _)) => format!("{base}/mcp/{platform}"),
        None => url.to_string(),
    }
}

#[derive(Debug)]
pub enum ShushuError {
    Unreachable,
    Tool(String),
    Bad(String),
}

impl ShushuError {
    pub fn message(&self) -> String {
        match self {
            ShushuError::Unreachable => "连不上发布 MCP，请检查 Mac 上拍板的「设置 → 给 AI 用」和服务端口".into(),
            ShushuError::Tool(m) => m.clone(),
            ShushuError::Bad(m) => format!("无法读取发布 MCP 的返回结果：{m}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XhsAccount {
    pub platform: String,
    pub account_id: String,
    pub nickname: String,
    pub status: String,
    pub status_label: String,
    pub selectable: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FoundNote {
    pub id: String,
    pub url: String,
}

#[derive(Clone)]
pub struct Shushu {
    url: String,
    token: Option<String>,
    http: reqwest::Client,
    check_deadline: Duration,
}

/// `publishedAt` is minute-precise and the platform's clock is not ours.
const PUBLISHED_SLACK: chrono::Duration = chrono::Duration::seconds(120);
/// How often, and how far apart, the 抖音 (and 哔哩哔哩, YouTube) list is read
/// for a new post.
const DOUYIN_LOOKS: usize = 6;
/// A platform publish uploads the whole video and fills its page: 45 minutes
/// covers the largest videos a plan makes.
const PUBLISH_TIMEOUT: Duration = Duration::from_secs(45 * 60);
/// Marks calls from the 运营 scheduler in 薯薯's MCP log.
const USER_AGENT: &str = "amux-ops";
#[cfg(not(test))]
const DOUYIN_LOOK_GAP: std::time::Duration = std::time::Duration::from_secs(10);
/// 薯薯 lists a post's text cut at 300 characters: a long caption matches
/// when the listed one is its start and too long to be a different post's.
fn same_caption(listed: &str, caption: &str) -> bool {
    listed == caption || (listed.chars().count() >= 200 && caption.starts_with(listed))
}

#[cfg(test)]
const DOUYIN_LOOK_GAP: std::time::Duration = std::time::Duration::from_millis(10);

impl Shushu {
    pub fn new(url: String, token: Option<String>) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            // Under the phone's 20 s, so it hears a reason, not a timeout.
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default();
        Shushu {
            url,
            token,
            http,
            check_deadline: Duration::from_secs(10),
        }
    }

    /// How long an unchecked account's check may take before it is left out.
    #[cfg(test)]
    pub fn check_deadline(mut self, d: Duration) -> Self {
        self.check_deadline = d;
        self
    }

    /// One `tools/call`; the tool's text answer parsed as JSON.
    pub async fn call(&self, tool: &str, args: Value) -> Result<Value, ShushuError> {
        self.call_within(tool, args, None).await
    }

    /// `call` for a tool that reads page after page (视频号's unanswered
    /// comments take about half a minute): waits up to two minutes.
    pub async fn call_long(&self, tool: &str, args: Value) -> Result<Value, ShushuError> {
        self.call_within(tool, args, Some(Duration::from_secs(120)))
            .await
    }

    /// A publish call: 薯薯 uploads the whole video before answering, so this
    /// waits far longer than a read.
    pub async fn publish(&self, tool: &str, args: Value) -> Result<Value, ShushuError> {
        self.call_within(tool, args, Some(PUBLISH_TIMEOUT)).await
    }

    /// Check one account before publishing. Unlike `accounts_on`, this always
    /// checks (an account whose last result is `ok` can have expired since).
    /// Returns an error when it is not `ok`, so the post is not attempted.
    pub async fn ensure_ready(
        &self,
        platform: &str,
        account_id: &str,
    ) -> Result<XhsAccount, ShushuError> {
        let rows = self
            .on(platform)
            .call_long("check_session", json!({"accountId": account_id}))
            .await?;
        let row = match &rows {
            Value::Array(a) => a.first().cloned().unwrap_or(Value::Null),
            other => other.clone(),
        };
        let status = row["status"].as_str().unwrap_or("");
        let label = row["statusLabel"].as_str().unwrap_or(status);
        // A check that itself failed (`error`) is not a login failure: the
        // publish tool opens the page again and can still work. Only the
        // platform saying the session is gone / restricted blocks the post.
        let hard = matches!(status, "expired" | "banned" | "verify") || status.is_empty();
        if hard || status == "unchecked" {
            let detail = row["lastCheckDetail"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("没有可用的登录态");
            return Err(ShushuError::Tool(format!(
                "账号 {account_id} 发布前检查未通过：{label}（{detail}）。请重新登录或打开自动续登录后再发"
            )));
        }
        Ok(XhsAccount {
            platform: platform.to_string(),
            account_id: account_id.to_string(),
            nickname: row["nickname"].as_str().unwrap_or("").to_string(),
            status: status.to_string(),
            status_label: label.to_string(),
            selectable: true,
        })
    }

    async fn call_within(
        &self,
        tool: &str,
        args: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, ShushuError> {
        let mut req = self
            .http
            .post(&self.url)
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": tool, "arguments": args},
            }));
        if let Some(t) = timeout {
            req = req.timeout(t);
        }
        if let Some(t) = &self.token {
            req = req.bearer_auth(t);
        }
        let resp = req.send().await.map_err(|_| ShushuError::Unreachable)?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(ShushuError::Tool(
                "发布 MCP 令牌无效，请检查「设置 → 给 AI 用」或手动配置的 shushu_token".into(),
            ));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| ShushuError::Bad(e.to_string()))?;
        if let Some(m) = body["error"]["message"].as_str() {
            return Err(ShushuError::Tool(m.to_string()));
        }
        let result = &body["result"];
        let text = result["content"][0]["text"].as_str().unwrap_or("");
        if result["isError"].as_bool() == Some(true) {
            return Err(ShushuError::Tool(text.to_string()));
        }
        serde_json::from_str(text).map_err(|_| ShushuError::Bad(text.chars().take(200).collect()))
    }

    /// The same shushu, on `platform`'s endpoint.
    pub fn on(&self, platform: &str) -> Shushu {
        Shushu {
            url: endpoint(&self.url, platform),
            ..self.clone()
        }
    }

    /// The Xiaohongshu accounts.
    pub async fn accounts(&self) -> Result<Vec<XhsAccount>, ShushuError> {
        self.accounts_on("xiaohongshu").await
    }

    /// `platform`'s accounts; those never checked are checked first, all at
    /// once, and one whose check runs too long is left unselectable.
    pub async fn accounts_on(&self, platform: &str) -> Result<Vec<XhsAccount>, ShushuError> {
        let list = self
            .call("list_accounts", json!({"platform": platform}))
            .await?;
        let checks = list
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|a| async move {
                if a["status"] != "unchecked" {
                    return a;
                }
                let check = self.call("check_session", json!({"accountId": a["accountId"]}));
                match tokio::time::timeout(self.check_deadline, check).await {
                    Ok(Ok(checked)) => checked,
                    Ok(Err(_)) => a,
                    Err(_) => {
                        let mut a = a;
                        a["statusLabel"] = json!("检测超时");
                        a
                    }
                }
            });
        let out = futures_util::future::join_all(checks)
            .await
            .into_iter()
            .map(|a| {
                let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
                XhsAccount {
                    platform: platform.to_string(),
                    account_id: s("accountId"),
                    nickname: s("nickname"),
                    status: s("status"),
                    status_label: s("statusLabel"),
                    selectable: a["status"] == "ok",
                }
            })
            .collect();
        Ok(out)
    }

    /// The publication's post, if it went out: the newest on the account's
    /// first page published no earlier than `since` and carrying its words.
    pub async fn find_note(
        &self,
        p: &super::model::Publication,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<FoundNote>, ShushuError> {
        match p.platform.as_str() {
            "channels" => {
                self.find_video(&p.account_id, &p.title, &p.desc, since)
                    .await
            }
            "douyin" => {
                self.find_douyin_video(
                    &p.account_id,
                    &p.title,
                    &p.desc,
                    since,
                    super::publish::POST_PUBLIC || p.public,
                )
                .await
            }
            "bilibili" => {
                self.find_bilibili_video(
                    &p.account_id,
                    &p.title,
                    since,
                    super::publish::POST_PUBLIC || p.public,
                )
                .await
            }
            "youtube" => {
                self.find_youtube_video(
                    &p.account_id,
                    &p.title,
                    since,
                    super::publish::POST_PUBLIC || p.public,
                )
                .await
            }
            // One text, title first: found by its first line.
            "kuaishou" => {
                self.find_by_text(
                    "kuaishou",
                    "kuaishou_list_posts",
                    &p.account_id,
                    &p.title,
                    since,
                )
                .await
            }
            "weibo" => {
                self.find_by_text("weibo", "weibo_list_posts", &p.account_id, &p.title, since)
                    .await
            }
            "toutiao" => {
                self.find_by_text(
                    "toutiao",
                    "toutiao_list_posts",
                    &p.account_id,
                    &p.title,
                    since,
                )
                .await
            }
            _ => {
                self.find_xhs_note(
                    &p.account_id,
                    &p.title,
                    since,
                    super::publish::POST_PUBLIC || p.public,
                )
                .await
            }
        }
    }

    /// A 视频号 video: by its short title, or its description as the page
    /// typed it (spacing may differ). It has no web page of its own.
    async fn find_video(
        &self,
        account_id: &str,
        title: &str,
        desc: &str,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let page = self
            .on("channels")
            .call_long("channels_list_posts", json!({"accountId": account_id}))
            .await?;
        let squash = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        let (title, desc) = (title.trim(), squash(desc));
        let found = page["posts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| {
                p["title"].as_str().map(str::trim) == Some(title)
                    || p["text"].as_str().map(squash).as_deref() == Some(desc.as_str())
            })
            .filter_map(|p| {
                let at = chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                (at >= since - PUBLISHED_SLACK).then_some((at, p))
            })
            .max_by_key(|(at, _)| *at)
            .and_then(|(_, p)| {
                Some(FoundNote {
                    id: p["id"].as_str()?.to_string(),
                    url: String::new(),
                })
            });
        Ok(found)
    }

    /// A 抖音 video: by its caption, which 抖音 keeps as the title and the
    /// description joined (spacing aside), of the
    /// asked visibility. A new post takes a few seconds to reach the list.
    async fn find_douyin_video(
        &self,
        account_id: &str,
        title: &str,
        desc: &str,
        since: chrono::DateTime<chrono::Utc>,
        public: bool,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let squash = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        let caption = squash(&format!("{title}{desc}"));
        for attempt in 0..DOUYIN_LOOKS {
            if attempt > 0 {
                tokio::time::sleep(DOUYIN_LOOK_GAP).await;
            }
            let page = self
                .on("douyin")
                .call_long("douyin_list_videos", json!({"accountId": account_id}))
                .await?;
            let found = page["posts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| {
                    p["text"]
                        .as_str()
                        .map(squash)
                        .is_some_and(|t| same_caption(&t, &caption))
                })
                // A public post shows 仅自己可见 while 抖音 reviews it (the first
                // minutes): looking for a public one, a private one will do, but
                // a public one with the same caption wins.
                .filter(|p| public || p["visibility"] == "private")
                .filter_map(|p| {
                    let at =
                        chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                    let wanted = (p["visibility"] == "private") != public;
                    (at >= since - PUBLISHED_SLACK).then_some(((wanted, at), p))
                })
                .max_by_key(|(key, _)| *key)
                .and_then(|(_, p)| {
                    let id = p["id"].as_str()?.to_string();
                    Some(FoundNote {
                        url: format!("https://www.douyin.com/video/{id}"),
                        id,
                    })
                });
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    }

    /// A post on 快手, 微博 or 今日头条: the newest on the first page, published
    /// no earlier than `since`, whose title or text starts with `title`
    /// (spacing aside). A new post takes a few seconds to reach the list.
    async fn find_by_text(
        &self,
        platform: &str,
        tool: &str,
        account_id: &str,
        title: &str,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let squash = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
        let head = squash(title);
        if head.is_empty() {
            return Ok(None);
        }
        for attempt in 0..DOUYIN_LOOKS {
            if attempt > 0 {
                tokio::time::sleep(DOUYIN_LOOK_GAP).await;
            }
            let page = self
                .on(platform)
                .call_long(tool, json!({"accountId": account_id}))
                .await?;
            let found = page["posts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| {
                    ["title", "text"]
                        .iter()
                        .any(|k| p[*k].as_str().is_some_and(|t| squash(t).starts_with(&head)))
                })
                .filter_map(|p| {
                    let at =
                        chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                    (at >= since - PUBLISHED_SLACK).then_some((at, p))
                })
                .max_by_key(|(at, _)| *at)
                .and_then(|(_, p)| {
                    Some(FoundNote {
                        id: p["id"].as_str().filter(|i| !i.is_empty())?.to_string(),
                        url: p["url"].as_str().unwrap_or("").to_string(),
                    })
                });
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    }

    /// A 哔哩哔哩 video: by its title, of the asked visibility. A public post
    /// still in review (审核中) comes back with no visibility at all, and
    /// counts: it went out, the platform only has yet to open it. A new post
    /// takes a few seconds to reach the list.
    async fn find_bilibili_video(
        &self,
        account_id: &str,
        title: &str,
        since: chrono::DateTime<chrono::Utc>,
        public: bool,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let title = title.trim();
        for attempt in 0..DOUYIN_LOOKS {
            if attempt > 0 {
                tokio::time::sleep(DOUYIN_LOOK_GAP).await;
            }
            let page = self
                .on("bilibili")
                .call_long("bilibili_list_posts", json!({"accountId": account_id}))
                .await?;
            let found = page["posts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| p["title"].as_str().map(str::trim) == Some(title))
                // A public post shows 仅自己可见 while 抖音 reviews it (the first
                // minutes): looking for a public one, a private one will do, but
                // a public one with the same caption wins.
                .filter(|p| public || p["visibility"] == "private")
                .filter_map(|p| {
                    let at =
                        chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                    let wanted = (p["visibility"] == "private") != public;
                    (at >= since - PUBLISHED_SLACK).then_some(((wanted, at), p))
                })
                .max_by_key(|(key, _)| *key)
                .and_then(|(_, p)| {
                    let id = p["id"].as_str().filter(|i| !i.is_empty())?.to_string();
                    let url = match p["url"].as_str().filter(|u| !u.is_empty()) {
                        Some(u) => u.to_string(),
                        None if id.starts_with("BV") => {
                            format!("https://www.bilibili.com/video/{id}")
                        }
                        None => String::new(),
                    };
                    Some(FoundNote { id, url })
                });
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    }

    /// A YouTube video: by its title, of the asked visibility. A video Studio
    /// is still processing may come back without a visibility yet, and counts
    /// like 哔哩哔哩's in-review post (it was published; YouTube applies the
    /// visibility once processing ends) — unless Studio still calls it a draft
    /// (`extra.draftStatus` other than `DRAFT_STATUS_NONE`), which never went
    /// out. A new upload takes a few seconds to reach the list.
    async fn find_youtube_video(
        &self,
        account_id: &str,
        title: &str,
        since: chrono::DateTime<chrono::Utc>,
        public: bool,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let title = title.trim();
        let wanted = if public { "public" } else { "private" };
        for attempt in 0..DOUYIN_LOOKS {
            if attempt > 0 {
                tokio::time::sleep(DOUYIN_LOOK_GAP).await;
            }
            let page = self
                .on("youtube")
                .call_long("youtube_list_posts", json!({"accountId": account_id}))
                .await?;
            let found = page["posts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| p["title"].as_str().map(str::trim) == Some(title))
                .filter(|p| match p["visibility"].as_str() {
                    Some(v) => v == wanted,
                    None => p["extra"]["draftStatus"]
                        .as_str()
                        .is_none_or(|d| d.is_empty() || d == "DRAFT_STATUS_NONE"),
                })
                .filter_map(|p| {
                    let at =
                        chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                    (at >= since - PUBLISHED_SLACK).then_some((at, p))
                })
                .max_by_key(|(at, _)| *at)
                .and_then(|(_, p)| {
                    let id = p["id"].as_str().filter(|i| !i.is_empty())?.to_string();
                    let url = p["url"]
                        .as_str()
                        .filter(|u| !u.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={id}"));
                    Some(FoundNote { id, url })
                });
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    }

    /// The newest note on the account's first page titled `title`, of the
    /// asked visibility, published no earlier than `since`.
    async fn find_xhs_note(
        &self,
        account_id: &str,
        title: &str,
        since: chrono::DateTime<chrono::Utc>,
        public: bool,
    ) -> Result<Option<FoundNote>, ShushuError> {
        let page = self
            .on("xiaohongshu")
            .call_long("xhs_list_notes", json!({"accountId": account_id}))
            .await?;
        let title = title.trim();
        let found = page["posts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["title"].as_str().map(str::trim) == Some(title))
            .filter(|p| (p["visibility"] == "private") != public)
            .filter_map(|p| {
                let at = chrono::DateTime::parse_from_rfc3339(p["publishedAt"].as_str()?).ok()?;
                (at >= since - PUBLISHED_SLACK).then_some((at, p))
            })
            .max_by_key(|(at, _)| *at)
            .and_then(|(_, p)| {
                let id = p["id"].as_str()?.to_string();
                let url = p["url"]
                    .as_str()
                    .filter(|u| !u.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("https://www.xiaohongshu.com/explore/{id}"));
                Some(FoundNote { id, url })
            });
        Ok(found)
    }
}

/// A stand-in shushu for tests here and in the runner.
#[cfg(test)]
pub(crate) mod fake {
    use axum::{http::HeaderMap, routing::post, Json, Router};
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    /// A fake shushu answering each tool with `reply(name, args)`; records
    /// the Authorization header of every request.
    pub async fn fake(
        reply: impl Fn(&str, &Value) -> Value + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        let reply = Arc::new(reply);
        // Every platform's endpoint answers the same way.
        let app = Router::new().route(
            "/mcp/{platform}",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let reply = reply.clone();
                let seen = seen2.clone();
                async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    seen.lock().unwrap().push(auth);
                    let name = body["params"]["name"].as_str().unwrap_or("").to_string();
                    Json(json!({"jsonrpc": "2.0", "id": body["id"], "result": reply(&name, &body["params"]["arguments"])}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{addr}/mcp/xiaohongshu"), seen)
    }

    pub fn text(v: Value) -> Value {
        json!({"content": [{"type": "text", "text": v.to_string()}]})
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{fake, text};
    use super::*;
    use serde_json::{json, Value};

    fn account(id: &str, status: &str) -> Value {
        json!({"accountId": id, "platform": "xiaohongshu", "nickname": format!("n-{id}"),
               "status": status, "statusLabel": format!("L-{status}")})
    }

    #[tokio::test]
    async fn accounts_marks_only_ok_selectable() {
        let (url, seen) = fake(|name, args| match name {
            "list_accounts" => text(json!([
                account("a", "ok"),
                account("b", "expired"),
                account("c", "unchecked")
            ])),
            "check_session" => {
                assert_eq!(args["accountId"], "c");
                text(account("c", "ok"))
            }
            _ => panic!("unexpected tool {name}"),
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let accounts = s.accounts().await.unwrap();
        let picks: Vec<bool> = accounts.iter().map(|a| a.selectable).collect();
        assert_eq!(picks, [true, false, true]);
        assert_eq!(accounts[2].status, "ok");
        assert_eq!(accounts[1].status_label, "L-expired");
        assert!(seen.lock().unwrap().iter().all(|a| a == "Bearer t"));
    }

    #[tokio::test]
    async fn find_note_matches_title_private_and_time() {
        let (url, _) = fake(|_, _| {
            text(json!({"accountId": "a", "posts": [
                {"id": "n1", "title": "十个技巧", "visibility": "public", "publishedAt": "2026-10-31T10:00:00.000Z", "url": "u1"},
                {"id": "n2", "title": "十个技巧", "visibility": "private", "publishedAt": "2026-10-31T09:50:00.000Z", "url": "u2"},
                {"id": "n3", "title": " 十个技巧 ", "visibility": "private", "publishedAt": "2026-10-31T09:59:00.000Z", "url": null}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-10-31T10:00:30Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let found = s
            .find_xhs_note("a", "十个技巧", since, false)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(found.id, "n3");
        assert_eq!(found.url, "https://www.xiaohongshu.com/explore/n3");
        assert!(s
            .find_xhs_note("a", "别的", since, false)
            .await
            .unwrap()
            .is_none());
        // A public note is found only when looking for one.
        let public = s
            .find_xhs_note("a", "十个技巧", since, true)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(public.id, "n1");
    }

    #[tokio::test]
    async fn a_douyin_video_is_found_by_its_caption_and_visibility() {
        let (url, _) = fake(|name, _| {
            assert_eq!(name, "douyin_list_videos");
            text(json!({"accountId": "d", "posts": [
                {"id": "old", "title": "手相准不准 掌纹是折痕\n#手相", "text": "手相准不准 掌纹是折痕\n#手相", "visibility": "private", "publishedAt": "2026-10-31T08:00:00.000Z"},
                {"id": "pub", "title": "手相准不准 掌纹是折痕\n#手相", "text": "手相准不准 掌纹是折痕\n#手相", "visibility": "public", "publishedAt": "2026-10-31T10:01:00.000Z"},
                {"id": "other", "title": "别的标题 掌纹是折痕\n#手相", "text": "别的标题 掌纹是折痕\n#手相", "visibility": "private", "publishedAt": "2026-10-31T10:02:00.000Z"},
                {"id": "new", "title": "手相准不准 掌纹是折痕  #手相 ", "text": "手相准不准 掌纹是折痕  #手相 ", "visibility": "private", "publishedAt": "2026-10-31T10:01:00.000Z"}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-10-31T10:00:30Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v001".into(),
            "douyin:d".into(),
            "全占".into(),
        );
        p.platform = "douyin".into();
        p.title = "手相准不准".into();
        p.desc = "掌纹是折痕\n#手相".into();
        // Posts go out public (POST_PUBLIC): the private one with the same caption is not it.
        assert_eq!(s.find_note(&p, since).await.unwrap().unwrap().id, "pub");
    }

    #[tokio::test]
    async fn a_long_douyin_caption_is_found_though_the_list_cuts_it_at_300() {
        let desc: String = "百慕大三角从此成了全世界最有名的魔鬼海域。\n\n".repeat(20);
        let caption = format!("百慕大三角真会吞船吗 {desc}");
        let cut: String = caption.chars().take(300).collect();
        let short: String = caption.chars().take(20).collect();
        let (url, _) = fake(move |_, _| {
            text(json!({"accountId": "d", "posts": [
                {"id": "stub", "title": short, "text": short, "visibility": "public", "publishedAt": "2026-11-10T12:59:43.000Z"},
                {"id": "it", "title": cut, "text": cut, "visibility": "public", "publishedAt": "2026-11-10T12:59:43.000Z"}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-11-10T12:50:42Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v003".into(),
            "douyin:d".into(),
            "全占说".into(),
        );
        p.platform = "douyin".into();
        p.title = "百慕大三角真会吞船吗".into();
        p.desc = desc;
        assert_eq!(s.find_note(&p, since).await.unwrap().unwrap().id, "it");
    }

    #[tokio::test]
    async fn a_public_douyin_video_is_found_while_it_is_still_in_review() {
        let (url, _) = fake(|_, _| {
            text(json!({"accountId": "d", "posts": [
                {"id": "review", "title": "一次刺杀 凶手当场被抓", "text": "一次刺杀 凶手当场被抓", "visibility": "private", "publishedAt": "2026-11-08T17:04:43.000Z"},
                {"id": "old", "title": "罗斯威尔 碎片", "text": "罗斯威尔 碎片", "visibility": "public", "publishedAt": "2026-11-08T14:17:55.000Z"}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-11-08T17:03:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v002".into(),
            "douyin:d".into(),
            "全占说".into(),
        );
        p.platform = "douyin".into();
        p.title = "一次刺杀".into();
        p.desc = "凶手当场被抓".into();
        assert_eq!(s.find_note(&p, since).await.unwrap().unwrap().id, "review");
    }

    #[tokio::test]
    async fn a_kuaishou_post_is_found_by_the_first_line_of_its_caption() {
        let (url, _) = fake(|name, _| {
            assert_eq!(name, "kuaishou_list_posts");
            text(json!({"accountId": "k", "posts": [
                {"id": "old", "title": null, "text": "手相准不准\n旧的", "publishedAt": "2026-10-31T08:00:00.000Z", "url": "https://www.kuaishou.com/short-video/old"},
                {"id": "new", "title": null, "text": "手相 准不准\n掌纹 #科普", "publishedAt": "2026-10-31T10:01:00.000Z", "url": "https://www.kuaishou.com/short-video/new"},
                {"id": "other", "title": null, "text": "别的", "publishedAt": "2026-10-31T10:02:00.000Z", "url": "https://www.kuaishou.com/short-video/other"}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-10-31T10:00:30Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v001".into(),
            "kuaishou:k".into(),
            "全占".into(),
        );
        p.platform = "kuaishou".into();
        p.title = "手相准不准".into();
        let found = s.find_note(&p, since).await.unwrap().unwrap();
        assert_eq!(
            (found.id.as_str(), found.url.as_str()),
            ("new", "https://www.kuaishou.com/short-video/new")
        );
    }

    #[tokio::test]
    async fn a_bilibili_video_is_found_by_its_title_even_in_review() {
        let (url, _) = fake(|name, _| {
            assert_eq!(name, "bilibili_list_posts");
            text(json!({"accountId": "b", "posts": [
                {"id": "BVold", "title": "手相准不准", "text": "掌纹", "visibility": "private", "publishedAt": "2026-10-31T08:00:00.000Z", "url": "https://www.bilibili.com/video/BVold"},
                {"id": "BVreview", "title": "手相准不准", "text": "掌纹", "visibility": null, "publishedAt": "2026-10-31T10:01:00.000Z", "url": null,
                 "extra": {"state": "-30", "stateDesc": "审核中"}},
                {"id": "BVother", "title": "别的标题", "text": "掌纹", "visibility": "private", "publishedAt": "2026-10-31T10:02:00.000Z", "url": "https://www.bilibili.com/video/BVother"},
                {"id": "BVnew", "title": " 手相准不准 ", "text": "掌纹", "visibility": "private", "publishedAt": "2026-10-31T10:01:00.000Z", "url": "https://www.bilibili.com/video/BVnew"}
            ]}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-10-31T10:00:30Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v001".into(),
            "bilibili:b".into(),
            "全占".into(),
        );
        p.platform = "bilibili".into();
        p.title = "手相准不准".into();
        // Posts go out public (POST_PUBLIC), so the private BVnew is not it; a public
        // post still in review is out: found, its page made up from the bvid.
        let found = s.find_note(&p, since).await.unwrap().unwrap();
        assert_eq!(found.id, "BVreview");
        assert_eq!(found.url, "https://www.bilibili.com/video/BVreview");
        p.title = "没发过".into();
        assert!(s.find_note(&p, since).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_youtube_video_is_found_by_its_title_even_while_processing() {
        let (url, _) = fake(|name, _| {
            assert_eq!(name, "youtube_list_posts");
            text(json!({"accountId": "youtube:UC1", "posts": [
                {"id": "old", "type": "video", "title": "Palm reading", "visibility": "public", "publishedAt": "2026-10-31T08:00:00.000Z", "url": "https://www.youtube.com/watch?v=old"},
                {"id": "draft", "type": "video", "title": "Palm reading", "visibility": null, "publishedAt": "2026-10-31T10:03:00.000Z", "url": "https://www.youtube.com/watch?v=draft",
                 "extra": {"draftStatus": "DRAFT_STATUS_DRAFT"}},
                {"id": "unl", "type": "video", "title": "Palm reading", "visibility": "unlisted", "publishedAt": "2026-10-31T10:02:30.000Z", "url": "https://www.youtube.com/watch?v=unl"},
                {"id": "proc", "type": "video", "title": " Palm reading ", "visibility": null, "publishedAt": "2026-10-31T10:01:00.000Z", "url": null,
                 "extra": {"status": "VIDEO_STATUS_UPLOADED"}},
                {"id": "other", "type": "video", "title": "Something else", "visibility": "public", "publishedAt": "2026-10-31T10:02:00.000Z", "url": "https://www.youtube.com/watch?v=other"}
            ], "nextCursor": null}))
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let since = chrono::DateTime::parse_from_rfc3339("2026-10-31T10:00:30Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut p = super::super::model::Publication::new(
            "p".into(),
            "v001".into(),
            "youtube:UC1".into(),
            "全占".into(),
        );
        p.platform = "youtube".into();
        p.title = "Palm reading".into();
        // Not the old one, the draft or the unlisted one: the processing upload,
        // its page made up from the id.
        let found = s.find_note(&p, since).await.unwrap().unwrap();
        assert_eq!(found.id, "proc");
        assert_eq!(found.url, "https://www.youtube.com/watch?v=proc");
        p.title = "Something else".into();
        let found = s.find_note(&p, since).await.unwrap().unwrap();
        assert_eq!(found.url, "https://www.youtube.com/watch?v=other");
        p.title = "Never posted".into();
        assert!(s.find_note(&p, since).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn tool_error_is_reported() {
        let (url, _) = fake(
            |_, _| json!({"isError": true, "content": [{"type": "text", "text": "账号已失效"}]}),
        )
        .await;
        let s = Shushu::new(url, Some("t".into()));
        match s.call("list_accounts", json!({})).await {
            Err(ShushuError::Tool(m)) => assert_eq!(m, "账号已失效"),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn unreachable_is_reported() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let s = Shushu::new(format!("http://127.0.0.1:{port}/mcp/xiaohongshu"), None);
        let e = s.accounts().await.unwrap_err();
        assert!(matches!(e, ShushuError::Unreachable), "{e:?}");
        assert!(e.message().contains("连不上"));
    }

    #[tokio::test]
    async fn slow_checks_run_together_and_time_out_unselectable() {
        use axum::{routing::post, Json, Router};
        // Its own thread and runtime, sleeping without blocking anyone.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp/xiaohongshu", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async move {
                listener.set_nonblocking(true).unwrap();
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                let app = Router::new().route(
                    "/mcp/xiaohongshu",
                    post(|Json(body): Json<Value>| async move {
                        let args = &body["params"]["arguments"];
                        let result = if body["params"]["name"] == "list_accounts" {
                            text(json!([
                                account("a", "unchecked"),
                                account("b", "unchecked")
                            ]))
                        } else {
                            let id = args["accountId"].as_str().unwrap().to_string();
                            let ms = if id == "a" { 1500 } else { 100 };
                            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
                            text(account(&id, "ok"))
                        };
                        Json(json!({"jsonrpc": "2.0", "id": 1, "result": result}))
                    }),
                );
                axum::serve(listener, app).await.unwrap();
            });
        });
        let s = Shushu::new(url, Some("t".into()))
            .check_deadline(std::time::Duration::from_millis(800));
        let started = std::time::Instant::now();
        let accounts = s.accounts().await.unwrap();
        assert!(
            started.elapsed() < std::time::Duration::from_millis(1400),
            "{:?}",
            started.elapsed()
        );
        assert!(!accounts[0].selectable);
        assert_eq!(accounts[0].status_label, "检测超时");
        assert!(accounts[1].selectable);
    }
}
