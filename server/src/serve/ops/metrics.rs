//! A topic's numbers: every post of each account, fetched from 薯薯, and the
//! posts of ours that look limited on one platform.

use super::{Ops, PlanConfig, TopicAccount};
use crate::serve::creation::shushu::Shushu;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// At most this many pages of one account's posts.
const MAX_PAGES: usize = 100;
const TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Default)]
pub(super) struct Snapshot {
    pub posts: Option<(String, Arc<Vec<Value>>)>,
    pub followers: Option<(i64, Option<i64>)>,
    pub loading: bool,
    pub failed: bool,
    checked: Option<Instant>,
}

impl Ops {
    pub(super) fn snapshot(&self, a: &TopicAccount) -> Snapshot {
        self.inner
            .metrics
            .lock()
            .unwrap()
            .get(&(a.platform.clone(), a.account_id.clone()))
            .cloned()
            .unwrap_or_default()
    }

    /// Keep using the on-disk post lists, with no access to the Mac's account DB.
    pub(crate) fn load_demo_followers(&self, demo: &crate::config::DemoConfig) {
        let mut cache = self.inner.metrics.lock().unwrap();
        for account in super::plans(self.root())
            .into_iter()
            .flat_map(|p| p.accounts())
        {
            if let Some(&[before, now]) = demo.followers.get(&account.account_id) {
                let key = (account.platform, account.account_id);
                cache.entry(key).or_default().followers = Some((now, Some(now - before)));
            }
        }
    }

    // Opening a board is not a clock tick: never run the agent, publish, or
    // notify. Coalesce concurrent requests from both clients, even on refresh.
    pub(super) fn refresh_metrics(&self, plan: &PlanConfig, force: bool) {
        if self.mgr().is_demo() {
            return;
        }
        for a in plan.accounts() {
            let key = (a.platform.clone(), a.account_id.clone());
            {
                let mut cache = self.inner.metrics.lock().unwrap();
                let snap = cache.entry(key.clone()).or_default();
                if snap.loading || (!force && snap.checked.is_some_and(|t| t.elapsed() < TTL)) {
                    continue;
                }
                snap.loading = true;
                snap.failed = false;
            }
            let ops = self.clone();
            tokio::spawn(async move {
                let id = a.account_id.clone();
                if let Ok(Some(counts)) =
                    tokio::task::spawn_blocking(move || super::followers::load(&id)).await
                {
                    ops.inner
                        .metrics
                        .lock()
                        .unwrap()
                        .entry(key.clone())
                        .or_default()
                        .followers = Some(counts);
                }
                let posts = match ops.mgr().shushu() {
                    Ok(mcp) => fetch_all(&mcp, &a).await.ok(),
                    Err(_) => None,
                };
                let mut cache = ops.inner.metrics.lock().unwrap();
                let snap = cache.entry(key).or_default();
                snap.loading = false;
                snap.checked = Some(Instant::now());
                if let Some(posts) = posts {
                    snap.posts = Some((
                        chrono::Local::now().date_naive().to_string(),
                        Arc::new(posts),
                    ));
                } else {
                    snap.failed = true;
                }
            });
        }
    }
}

fn list_tool(platform: &str) -> Option<&'static str> {
    Some(match platform {
        "douyin" => "douyin_list_videos",
        "channels" => "channels_list_posts",
        "xiaohongshu" => "xhs_list_notes",
        "bilibili" => "bilibili_list_posts",
        "youtube" => "youtube_list_posts",
        "kuaishou" => "kuaishou_list_posts",
        "toutiao" => "toutiao_list_posts",
        "weibo" => "weibo_list_posts",
        _ => return None,
    })
}

/// Every post of the account, page after page while the cursor moves.
pub async fn fetch_all(shushu: &Shushu, account: &TopicAccount) -> Result<Vec<Value>, String> {
    let tool = list_tool(&account.platform).ok_or("这个平台拉不了数据")?;
    let s = shushu.on(&account.platform);
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    let mut seen = std::collections::HashSet::new();
    for _ in 0..MAX_PAGES {
        let mut args = json!({ "accountId": account.account_id });
        if let Some(c) = &cursor {
            args["cursor"] = json!(c);
        }
        // A single 视频号 page often takes 10–15 seconds.
        let page = if account.platform == "channels" {
            s.call_long(tool, args).await
        } else {
            s.call(tool, args).await
        }
        .map_err(|e| e.message())?;
        if page["accountId"]
            .as_str()
            .is_some_and(|id| id != account.account_id)
        {
            return Err("账号不匹配".into());
        }
        let posts = page["posts"].as_array().ok_or("没有作品列表")?;
        out.extend(
            posts
                .iter()
                .filter(|p| p["id"].is_null() || seen.insert(p["id"].to_string()))
                .cloned(),
        );
        let next = match &page["nextCursor"] {
            Value::String(c) => Some(c.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        };
        if next.as_deref().is_none_or(str::is_empty) || next == cursor || posts.is_empty() {
            return Ok(out);
        }
        cursor = next;
    }
    Err("作品页数超过上限".into())
}

/// One of our posts on one platform: the item it is, and its id there.
#[derive(Debug, Clone)]
pub struct Ours {
    pub item_id: String,
    pub title: String,
    pub platform: String,
    pub note_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Limit {
    pub item_id: String,
    pub title: String,
    pub platform: String,
    pub reason: String,
}

fn views(p: &Value) -> u64 {
    p["metrics"]["views"].as_u64().unwrap_or(0)
}

fn published(p: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    match &p["publishedAt"] {
        Value::String(s) => chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|t| t.with_timezone(&chrono::Utc)),
        Value::Number(n) => chrono::DateTime::from_timestamp_millis(n.as_i64()?),
        _ => None,
    }
}

/// The middle view count of the account's other posts of the last 30 days.
fn median(posts: &[Value], except: &str, now: chrono::DateTime<chrono::Utc>) -> Option<u64> {
    let mut v: Vec<u64> = posts
        .iter()
        .filter(|p| p["id"].as_str() != Some(except))
        .filter(|p| published(p).is_some_and(|t| now - t <= chrono::Duration::days(30)))
        .map(views)
        .collect();
    if v.is_empty() {
        return None;
    }
    v.sort_unstable();
    Some(v[v.len() / 2])
}

fn label(p: &str) -> &str {
    match p {
        "douyin" => "抖音",
        "channels" => "视频号",
        "xiaohongshu" => "小红书",
        "bilibili" => "哔哩哔哩",
        "youtube" => "YouTube",
        "kuaishou" => "快手",
        "toutiao" => "今日头条",
        "weibo" => "微博",
        other => other,
    }
}

/// Our posts that look limited on one platform: made private / friends-only
/// there, or a day on far under that account's usual while the same video
/// does as usual on another platform. Low everywhere is a weak topic, not a
/// limit.
pub fn suspected_limits(
    ours: &[Ours],
    posts: &BTreeMap<String, Vec<Value>>,
    now: chrono::DateTime<chrono::Utc>,
) -> Vec<Limit> {
    let find = |o: &Ours| {
        posts
            .get(&o.platform)?
            .iter()
            .find(|p| p["id"].as_str() == Some(o.note_id.as_str()))
    };
    let mut out = Vec::new();
    for o in ours {
        let Some(p) = find(o) else { continue };
        let reason = match p["visibility"].as_str().unwrap_or("public") {
            "public" => {
                let old_enough =
                    published(p).is_some_and(|t| now - t >= chrono::Duration::hours(24));
                let Some(m) = median(&posts[&o.platform], &o.note_id, now) else {
                    continue;
                };
                if !old_enough || views(p) * 10 >= m {
                    continue;
                }
                // The same video elsewhere, doing as usual there.
                let elsewhere = ours
                    .iter()
                    .filter(|x| x.item_id == o.item_id && x.platform != o.platform)
                    .find_map(|x| {
                        let q = find(x)?;
                        let mx = median(&posts[&x.platform], &x.note_id, now)?;
                        (views(q) >= mx)
                            .then(|| format!("{} {} 播放", label(&x.platform), views(q)))
                    });
                let Some(elsewhere) = elsewhere else { continue };
                format!("播放 {}，远低于平时（中位 {m}）；{elsewhere}", views(p))
            }
            "friends" => "被设为好友可见".to_string(),
            _ => "被设为仅自己可见".to_string(),
        };
        out.push(Limit {
            item_id: o.item_id.clone(),
            title: o.title.clone(),
            platform: o.platform.clone(),
            reason,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::shushu::fake::{fake, text};

    fn post(id: &str, views: u64, hours_ago: i64, visibility: &str) -> Value {
        let at = chrono::Utc::now() - chrono::Duration::hours(hours_ago);
        json!({"id": id, "visibility": visibility, "publishedAt": at.to_rfc3339(),
               "metrics": {"views": views}})
    }

    /// An account's other posts, around `median` views, a few days old.
    fn others(prefix: &str, median: u64) -> Vec<Value> {
        (0..5)
            .map(|i| {
                post(
                    &format!("{prefix}{i}"),
                    median - 2 + i,
                    72 + i as i64,
                    "public",
                )
            })
            .collect()
    }

    fn ours(platform: &str, note: &str) -> Ours {
        Ours {
            item_id: "2026-11-09#4".into(),
            title: "道西战争".into(),
            platform: platform.into(),
            note_id: note.into(),
        }
    }

    #[tokio::test]
    async fn fetch_all_follows_cursors() {
        let (url, _) = fake(|name, args| {
            assert_eq!(name, "douyin_list_videos");
            match args["cursor"].as_str() {
                None => text(json!({"posts": [{"id": "a"}], "nextCursor": "2"})),
                Some("2") => text(json!({"posts": [{"id": "b"}], "nextCursor": "3"})),
                // A cursor that does not move ends it too.
                _ => text(json!({"posts": [{"id": "c"}], "nextCursor": "3"})),
            }
        })
        .await;
        let s = Shushu::new(url, Some("t".into()));
        let acct = TopicAccount {
            platform: "douyin".into(),
            account_id: "douyin:1".into(),
            nickname: "全占说".into(),
        };
        let posts = fetch_all(&s, &acct).await.unwrap();
        let ids: Vec<&str> = posts.iter().filter_map(|p| p["id"].as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
    }

    #[test]
    fn private_on_one_platform_is_a_limit() {
        let mut d = others("d", 2000);
        d.push(post("mine", 22, 30, "private"));
        let posts = [("douyin".to_string(), d)].into();
        let limits = suspected_limits(&[ours("douyin", "mine")], &posts, chrono::Utc::now());
        assert_eq!(limits.len(), 1);
        assert!(
            limits[0].reason.contains("仅自己可见"),
            "{}",
            limits[0].reason
        );
    }

    #[test]
    fn low_on_one_platform_normal_on_the_other_is_a_limit() {
        let mut d = others("d", 2000);
        d.push(post("dy", 22, 30, "public"));
        let mut c = others("c", 900);
        c.push(post("ch", 1275, 30, "public"));
        let posts = [("douyin".to_string(), d), ("channels".to_string(), c)].into();
        let limits = suspected_limits(
            &[ours("douyin", "dy"), ours("channels", "ch")],
            &posts,
            chrono::Utc::now(),
        );
        assert_eq!(limits.len(), 1);
        assert_eq!(limits[0].platform, "douyin");
        assert!(limits[0].reason.contains("1275"), "{}", limits[0].reason);
    }

    #[test]
    fn young_or_low_everywhere_is_not_a_limit() {
        let mut d = others("d", 2000);
        d.push(post("dy", 22, 5, "public"));
        let mut c = others("c", 900);
        c.push(post("ch", 30, 5, "public"));
        let young = [
            ("douyin".to_string(), d.clone()),
            ("channels".to_string(), c.clone()),
        ]
        .into();
        let both = [ours("douyin", "dy"), ours("channels", "ch")];
        assert!(
            suspected_limits(&both, &young, chrono::Utc::now()).is_empty(),
            "too young"
        );
        d.pop();
        d.push(post("dy", 22, 30, "public"));
        c.pop();
        c.push(post("ch", 30, 30, "public"));
        let low = [("douyin".to_string(), d), ("channels".to_string(), c)].into();
        assert!(
            suspected_limits(&both, &low, chrono::Utc::now()).is_empty(),
            "low on both"
        );
    }
}
