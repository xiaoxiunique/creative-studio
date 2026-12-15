//! A topic's comments: before the daily duty, the comments nobody has
//! answered yet are fetched from 薯薯 into `comments/<day>.json` for the
//! agent; it writes the replies it wants into `replies/<day>.json`, and
//! they go out from here one at a time, spaced out and capped per day.

use super::{load_plan, Ops, PlanConfig};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

/// Platforms whose comments are answered. 抖音 is left out: trying to reply
/// there on 2026-11-16 got the account logged out.
pub const PLATFORMS: [&str; 1] = ["channels"];
/// Most replies sent a day per topic, so the account does not look like a bot.
pub const REPLIES_PER_DAY: usize = 20;
/// Longest reply, in characters (both platforms' limit is higher).
pub const REPLY_MAX: usize = 100;
/// How long a count of unanswered comments is shown before it is made again.
const COUNTS_FRESH: Duration = if cfg!(test) {
    Duration::ZERO
} else {
    Duration::from_secs(300)
};
/// Between two replies.
const GAP: Duration = if cfg!(test) {
    Duration::ZERO
} else {
    Duration::from_secs(40)
};

/// One reply the agent wrote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub platform: String,
    pub account_id: String,
    pub post_id: String,
    pub comment_id: String,
    pub text: String,
}

/// What became of a reply, in `replies/<day>-sent.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    #[serde(flatten)]
    pub reply: Reply,
    pub ok: bool,
    pub error: Option<String>,
}

/// Whether the plan posts anywhere 薯薯 answers comments.
pub fn has_comments(plan: &PlanConfig) -> bool {
    plan.accounts()
        .iter()
        .any(|a| PLATFORMS.contains(&a.platform.as_str()))
}

/// Why a reply is not sent, or None when it can go.
pub fn reply_problem(plan: &PlanConfig, r: &Reply) -> Option<String> {
    if !PLATFORMS.contains(&r.platform.as_str()) {
        return Some(format!("{} 不能回评论", r.platform));
    }
    if !plan
        .accounts()
        .iter()
        .any(|a| a.platform == r.platform && a.account_id == r.account_id)
    {
        return Some(format!("{} 不是这个选题的账号", r.account_id));
    }
    if r.post_id.is_empty() || r.comment_id.is_empty() {
        return Some("缺 postId / commentId".into());
    }
    let n = r.text.trim().chars().count();
    if n == 0 || n > REPLY_MAX {
        return Some(format!("回复要 1–{REPLY_MAX} 字（现在 {n} 字）"));
    }
    None
}

/// `platform|commentId`: how a sent reply is remembered.
fn key(r: &Reply) -> String {
    format!("{}|{}", r.platform, r.comment_id)
}

impl Ops {
    fn ops_dir(&self, name: &str, sub: &str) -> std::path::PathBuf {
        self.root().join("operations").join(name).join(sub)
    }

    /// Writes the plan's unanswered comments to `comments/<today>.json`;
    /// how many, or None when 薯薯 could not be asked.
    pub(crate) async fn fetch_comments(&self, plan: &PlanConfig, today: &str) -> Option<usize> {
        if !has_comments(plan) {
            return None;
        }
        let shushu = self.mgr().shushu().ok()?;
        let mut all = Vec::new();
        for platform in PLATFORMS {
            let answer = shushu
                .call_long(
                    "list_unreplied_comments",
                    json!({"days": 7, "platform": platform}),
                )
                .await
                .ok()?;
            all.extend(answer["comments"].as_array().cloned().unwrap_or_default());
        }
        let ours: Vec<Value> = all
            .into_iter()
            .filter(|c| PLATFORMS.iter().any(|p| c["platform"] == *p))
            .filter(|c| {
                plan.accounts().iter().any(|a| {
                    c["platform"] == a.platform.as_str() && c["accountId"] == a.account_id.as_str()
                })
            })
            .collect();
        let dir = self.ops_dir(&plan.name, "comments");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(
            dir.join(format!("{today}.json")),
            serde_json::to_vec_pretty(&ours).unwrap_or_default(),
        );
        Some(ours.len())
    }

    /// Every account's comments nobody has answered yet (薯薯's list, less
    /// replies sent here it may not show yet), with the plan that answers
    /// them, if any, and whether that plan is busy.
    pub(crate) async fn unreplied(&self) -> Result<Value, String> {
        let shushu = self
            .mgr()
            .shushu()
            .map_err(|_| crate::serve::creation::shushu::MCP_SETUP.to_string())?;
        let (mut all, mut errors) = (Vec::new(), Vec::new());
        for platform in PLATFORMS {
            let answer = shushu
                .call_long(
                    "list_unreplied_comments",
                    json!({"days": 7, "platform": platform}),
                )
                .await
                .map_err(|e| e.message())?;
            all.extend(answer["comments"].as_array().cloned().unwrap_or_default());
            errors.extend(answer["errors"].as_array().cloned().unwrap_or_default());
        }
        let plans: Vec<PlanConfig> = super::plans(self.root())
            .into_iter()
            .filter(has_comments)
            .collect();
        let mut accounts = serde_json::Map::new();
        for c in all {
            let (Some(platform), Some(id)) = (c["platform"].as_str(), c["accountId"].as_str())
            else {
                continue;
            };
            if !PLATFORMS.contains(&platform) {
                continue;
            }
            let plan = plans.iter().find(|p| {
                p.accounts()
                    .iter()
                    .any(|a| a.platform == platform && a.account_id == id)
            });
            let sent = format!("{platform}|{}", c["id"].as_str().unwrap_or_default());
            if plan.is_some_and(|p| self.state(&p.name).replied.contains(&sent)) {
                continue;
            }
            let entry = accounts.entry(id.to_string()).or_insert_with(|| {
                json!({
                    "unreplied": 0,
                    "plan": plan.map(|p| p.name.clone()),
                    "busy": plan.is_some_and(|p| self.agent_busy(&p.name) || self.state(&p.name).replying.is_some()),
                })
            });
            entry["unreplied"] = json!(entry["unreplied"].as_u64().unwrap_or(0) + 1);
        }
        Ok(json!({"accounts": accounts, "errors": errors}))
    }

    /// The last count of unanswered comments. Counting takes 薯薯 about
    /// half a minute, longer than the phone waits, so a count older than
    /// `COUNTS_FRESH` is made again in the background; `counting` says so
    /// and the page asks again.
    pub(crate) fn unreplied_counts(&self) -> Value {
        use std::sync::atomic::Ordering;
        if !self.enabled() {
            let mut v = self
                .inner
                .comment_counts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .map(|(_, v)| v.clone())
                .unwrap_or_else(|| json!({"accounts": {}, "errors": []}));
            v["counting"] = json!(false);
            return v;
        }
        let last = self
            .inner
            .comment_counts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let fresh = last
            .as_ref()
            .is_some_and(|(at, _)| at.elapsed() < COUNTS_FRESH);
        if !fresh && !self.inner.counting.swap(true, Ordering::SeqCst) {
            let me = self.clone();
            tokio::spawn(async move {
                let v = me
                    .unreplied()
                    .await
                    .unwrap_or_else(|e| json!({"accounts": {}, "errors": [e]}));
                *me.inner
                    .comment_counts
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some((std::time::Instant::now(), v));
                me.inner.counting.store(false, Ordering::SeqCst);
            });
        }
        let mut v = last
            .map(|(_, v)| v)
            .unwrap_or_else(|| json!({"accounts": {}, "errors": []}));
        v["counting"] = json!(!fresh);
        v
    }

    /// Answer the plan's comments now instead of at the daily duty: in the
    /// background today's are fetched and the agent writes the replies,
    /// which then go out spaced as usual.
    pub(crate) fn reply_now(&self, name: &str) -> Result<(), String> {
        if !self.enabled() {
            return Err("运营时钟已关闭（[ops] enabled = false）".into());
        }
        let plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        if !has_comments(&plan) {
            return Err("这个运营计划没有能回评论的账号（现在只回视频号）".into());
        }
        if self.agent_busy(name) {
            return Err("运营助手正在干活，等这一轮做完".into());
        }
        // Counted again next time: these are about to be answered.
        *self
            .inner
            .comment_counts
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
        let me = self.clone();
        let name = name.to_string();
        tokio::spawn(async move {
            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
            let said = match me.fetch_comments(&plan, &today).await {
                None => Err("连不上薯薯，读不到评论".to_string()),
                Some(0) => Err("没有要回的评论".to_string()),
                Some(_) => me.say(&name, super::agent::Ask::Comments { today }),
            };
            if let Err(why) = said {
                me.mgr()
                    .notify(&plan.product, &format!("没回评论：{why}"), "");
            }
        });
        Ok(())
    }

    /// Sends today's replies in the background, unless that is already going.
    pub(crate) fn start_replying(&self, name: &str) {
        if !self.enabled() {
            return;
        }
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        if !self
            .ops_dir(name, "replies")
            .join(format!("{today}.json"))
            .exists()
        {
            return;
        }
        let me = self.clone();
        let name = name.to_string();
        tokio::spawn(async move {
            me.send_replies(&name, &today).await;
        });
    }

    /// Sends `replies/<day>.json` entries not sent before, at most
    /// `REPLIES_PER_DAY` a day; how many went out.
    pub(crate) async fn send_replies(&self, name: &str, day: &str) -> usize {
        let Some(plan) = load_plan(self.root(), name) else {
            return 0;
        };
        // One sender per topic at a time.
        if !self.with_state(name, |st| st.replying.replace(day.to_string()).is_none()) {
            return 0;
        }
        let dir = self.ops_dir(name, "replies");
        let wanted: Vec<Reply> = std::fs::read(dir.join(format!("{day}.json")))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let sent_path = dir.join(format!("{day}-sent.json"));
        let mut log: Vec<Sent> = std::fs::read(&sent_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let shushu = self.mgr().shushu();
        let mut sent = 0;
        for r in wanted {
            let done = self.state(name).replied.contains(&key(&r))
                || log.iter().any(|s| key(&s.reply) == key(&r));
            if done {
                continue;
            }
            if log.iter().filter(|s| s.ok).count() >= REPLIES_PER_DAY {
                break;
            }
            let outcome = match (reply_problem(&plan, &r), &shushu) {
                (Some(why), _) => Err(why),
                (None, Err(_)) => Err(crate::serve::creation::shushu::MCP_SETUP.to_string()),
                (None, Ok(s)) => {
                    if sent > 0 {
                        tokio::time::sleep(GAP).await;
                    }
                    s.call(
                        "reply_comment",
                        json!({"platform": r.platform, "accountId": r.account_id,
                               "postId": r.post_id, "commentId": r.comment_id, "text": r.text.trim()}),
                    )
                    .await
                    .map(|_| ())
                    .map_err(|e| e.message())
                }
            };
            if outcome.is_ok() {
                sent += 1;
                self.with_state(name, |st| st.replied.insert(key(&r)));
            }
            log.push(Sent {
                reply: r,
                ok: outcome.is_ok(),
                error: outcome.err(),
            });
            let _ = std::fs::write(
                &sent_path,
                serde_json::to_vec_pretty(&log).unwrap_or_default(),
            );
        }
        self.with_state(name, |st| st.replying = None);
        if sent > 0 {
            self.mgr()
                .notify(&plan.product, &format!("回了 {sent} 条评论"), "");
        }
        sent
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::shushu::fake::{fake, text};
    use crate::serve::ops::routes::tests::{serve_full, Srv};
    use std::sync::{Arc, Mutex};

    fn topic() -> Value {
        json!({"name": "qz", "product": "全占说", "template": "p-x",
            "accounts": [
                {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
            "perDay": 4,
            "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                      "weekend": ["10:30", "15:00", "20:00", "22:00"]}})
    }

    fn reply(platform: &str, account: &str, cid: &str, text: &str) -> Value {
        json!({"platform": platform, "accountId": account, "postId": "p1", "commentId": cid, "text": text})
    }

    /// A topic with a fake 薯薯 that lists `comments` and records every reply.
    async fn setup(comments: Value) -> (Srv, Arc<Mutex<Vec<Value>>>) {
        let replies: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let log = replies.clone();
        let (url, _) = fake(move |name, args| match name {
            "list_unreplied_comments" => text(json!({"comments": comments.clone(), "errors": []})),
            "reply_comment" => {
                log.lock().unwrap().push(args.clone());
                if args["text"] == "FAIL" {
                    return json!({"isError": true, "content": [{"type": "text", "text": "评论被删了"}]});
                }
                text(json!({"id": "r1"}))
            }
            _ => text(json!([])),
        })
        .await;
        let notifier: crate::serve::creation::runner::Notifier =
            Arc::new(|_: &str, _: &str, _: &str| {});
        let s = serve_full("true".into(), Some(url), notifier).await;
        s.post("/api/ops/plans", topic()).send().await.unwrap();
        (s, replies)
    }

    fn write_replies(s: &Srv, day: &str, list: Value) {
        let dir = s.ops.root().join("operations/qz/replies");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("{day}.json")), list.to_string()).unwrap();
    }

    #[tokio::test]
    async fn comments_for_the_agent_are_only_this_topic_s_accounts() {
        let (s, _) = setup(json!([
            {"platform": "channels", "accountId": "channels:2", "id": "c1", "text": "讲得好"},
            {"platform": "channels", "accountId": "channels:9", "id": "c2", "text": "别的号"},
            {"platform": "channels", "accountId": "channels:2", "id": "c3", "text": "[强]"},
            {"platform": "douyin", "accountId": "douyin:1", "id": "c4", "text": "抖音的先不回"}]))
        .await;
        let plan = load_plan(s.ops.root(), "qz").unwrap();
        assert_eq!(s.ops.fetch_comments(&plan, "2026-11-17").await, Some(2));
        let saved: Vec<Value> = serde_json::from_slice(
            &std::fs::read(s.ops.root().join("operations/qz/comments/2026-11-17.json")).unwrap(),
        )
        .unwrap();
        let ids: Vec<&str> = saved.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["c1", "c3"]);
    }

    #[tokio::test]
    async fn replies_go_out_once_each_and_bad_ones_are_kept_back() {
        let (s, replies) = setup(json!([])).await;
        write_replies(
            &s,
            "2026-11-17",
            json!([
                reply("channels", "channels:2", "c1", "谢谢指正！"),
                reply("channels", "channels:9", "c2", "不是这个选题的号"),
                reply("douyin", "douyin:1", "c3", "抖音先不回"),
                reply("channels", "channels:2", "c4", " "),
                reply("channels", "channels:2", "c5", "FAIL"),
                reply("channels", "channels:2", "c6", "下期讲这个"),
            ]),
        );
        assert_eq!(s.ops.send_replies("qz", "2026-11-17").await, 2);
        let calls: Vec<String> = replies
            .lock()
            .unwrap()
            .iter()
            .map(|r| r["commentId"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(calls, ["c1", "c5", "c6"]);
        let log: Vec<Sent> = serde_json::from_slice(
            &std::fs::read(
                s.ops
                    .root()
                    .join("operations/qz/replies/2026-11-17-sent.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(log.iter().filter(|x| x.ok).count(), 2);
        assert!(log
            .iter()
            .any(|x| x.reply.comment_id == "c2"
                && x.error.as_deref().unwrap().contains("不是这个选题")));
        assert!(log
            .iter()
            .any(|x| x.reply.comment_id == "c5" && x.error.as_deref() == Some("评论被删了")));
        // Run again (the agent talked again): nothing is sent twice.
        assert_eq!(s.ops.send_replies("qz", "2026-11-17").await, 0);
        assert_eq!(replies.lock().unwrap().len(), 3);
        // A comment answered yesterday is not answered again today.
        write_replies(
            &s,
            "2026-11-18",
            json!([reply("channels", "channels:2", "c1", "再谢一次")]),
        );
        assert_eq!(s.ops.send_replies("qz", "2026-11-18").await, 0);
    }

    #[tokio::test]
    async fn the_daily_duty_tick_fetches_comments_for_the_agent() {
        use chrono::TimeZone;
        let (s, _) = setup(
            json!([{"platform": "channels", "accountId": "channels:2", "id": "c1", "text": "讲得好"}]),
        )
        .await;
        let plan = load_plan(s.ops.root(), "qz").unwrap();
        let at = chrono::Local
            .with_ymd_and_hms(2026, 11, 17, 18, 1, 0)
            .unwrap();
        s.ops.tick_plan(&plan, at).await;
        assert!(s
            .ops
            .root()
            .join("operations/qz/comments/2026-11-17.json")
            .exists());
    }

    #[tokio::test]
    async fn unreplied_counts_are_per_account_with_its_plan() {
        let (s, _) = setup(json!([
            {"platform": "channels", "accountId": "channels:2", "id": "c1", "text": "讲得好"},
            {"platform": "channels", "accountId": "channels:2", "id": "c3", "text": "[强]"},
            {"platform": "channels", "accountId": "channels:9", "id": "c2", "text": "别的号"}]))
        .await;
        // Sent a minute ago, the platform may not show it yet.
        s.ops
            .with_state("qz", |st| st.replied.insert("channels|c3".into()));
        // Counting takes 薯薯 longer than the phone waits: it goes on in the
        // background and the page asks again.
        let mut v = Value::Null;
        for _ in 0..100 {
            v = s
                .get("/api/ops/comments")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if v["accounts"]["channels:2"].is_object() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(v["accounts"]["channels:2"]["unreplied"], 1);
        assert_eq!(v["accounts"]["channels:2"]["plan"], "qz");
        assert_eq!(v["accounts"]["channels:9"]["unreplied"], 1);
        assert!(v["accounts"]["channels:9"]["plan"].is_null());
    }

    #[tokio::test]
    async fn reply_now_hands_today_s_comments_to_the_agent() {
        let (s, _) = setup(
            json!([{"platform": "channels", "accountId": "channels:2", "id": "c1", "text": "讲得好"}]),
        )
        .await;
        let r = s
            .post("/api/ops/plans/qz/comments/reply", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: Value = r.json().await.unwrap();
        assert_eq!(v["started"], true);
        // Fetching the comments and the agent's turn go on in the background.
        let asked = || {
            s.ops
                .state("qz")
                .messages
                .iter()
                .any(|m| m.role == "user" && m.text.contains("回评论"))
        };
        for _ in 0..100 {
            if asked() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(asked());
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        assert!(s
            .ops
            .root()
            .join(format!("operations/qz/comments/{today}.json"))
            .exists());
    }

    #[tokio::test]
    async fn at_most_twenty_replies_a_day() {
        let (s, replies) = setup(json!([])).await;
        let list: Vec<Value> = (0..25)
            .map(|i| reply("channels", "channels:2", &format!("c{i}"), "谢谢"))
            .collect();
        write_replies(&s, "2026-11-17", json!(list));
        assert_eq!(
            s.ops.send_replies("qz", "2026-11-17").await,
            REPLIES_PER_DAY
        );
        assert_eq!(replies.lock().unwrap().len(), REPLIES_PER_DAY);
    }
}
