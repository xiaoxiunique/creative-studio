//! What the 运营 board shows beside the items: the agent's latest direction
//! and each platform's numbers from the fetched post lists.

use super::{Ops, PlanConfig};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

/// The journal's last 今天的方向: the text after it on its line, or, when
/// it is a heading (`**今天的方向和依据**：`), the lines under it up to the
/// next blank line or heading. A line that itself ends in a colon
/// (`…依据：`) gets the lines under it too.
pub fn direction(root: &Path, plan: &PlanConfig) -> Value {
    let journal = std::fs::read_to_string(super::plan_dir(root, &plan.name).join("journal.md"))
        .unwrap_or_default();
    let lines: Vec<&str> = journal.lines().collect();
    let text = lines
        .iter()
        .rposition(|l| l.contains("今天的方向"))
        .map(|i| {
            let line = lines[i].replace("**", "");
            let after = line
                .split_once('：')
                .or_else(|| line.split_once(':'))
                .map(|(_, t)| t.trim().to_string())
                .unwrap_or_default();
            let below = || {
                lines[i + 1..]
                    .iter()
                    .map(|l| l.trim())
                    .skip_while(|l| l.is_empty())
                    .take_while(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("**"))
                    .map(|l| l.trim_start_matches(['-', '*', ' ']).to_string())
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            if after.is_empty() {
                return below();
            }
            // 「…依据：」结尾：依据列在下面几行
            if after.ends_with('：') || after.ends_with(':') {
                let list = below();
                if !list.is_empty() {
                    return format!("{after}\n{list}");
                }
            }
            after
        })
        .unwrap_or_default();
    json!({ "text": text })
}

fn views(p: &Value) -> u64 {
    p["metrics"]["views"].as_u64().unwrap_or(0)
}

fn collects(p: &Value) -> u64 {
    let m = &p["metrics"];
    m["collects"]
        .as_u64()
        .or_else(|| m["favorites"].as_u64())
        .unwrap_or(0)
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

/// The newest metrics file of a platform: its date and its posts.
fn latest_file(root: &Path, plan: &PlanConfig, platform: &str) -> (String, Vec<Value>) {
    let dir = super::plan_dir(root, &plan.name).join("metrics");
    let suffix = format!("-{platform}.json");
    let mut files: Vec<String> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(&suffix))
        .collect();
    files.sort();
    let Some(last) = files.last() else {
        return (String::new(), Vec::new());
    };
    let posts = std::fs::read_to_string(dir.join(last))
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok())
        .unwrap_or_default();
    (last.trim_end_matches(&suffix).to_string(), posts)
}

/// Per platform the newest post list, slimmed for a phone (title is the
/// first line, no full text) and with each post's category, for the
/// numbers page to cut as it likes.
pub fn posts(ops: &Ops, plan: &PlanConfig) -> Value {
    let root = ops.root();
    let categories: serde_json::Map<String, Value> =
        std::fs::read_to_string(super::plan_dir(root, &plan.name).join("categories.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
    let mut out = serde_json::Map::new();
    for a in plan.accounts() {
        let (day, list) = ops.snapshot(&a).posts.unwrap_or_else(|| {
            let (day, posts) = latest_file(root, plan, &a.platform);
            (day, Arc::new(posts))
        });
        let posts: Vec<Value> = list
            .iter()
            .map(|p| {
                let id = match &p["id"] {
                    Value::String(s) => s.clone(),
                    v => v.to_string(),
                };
                json!({
                    "id": id,
                    "title": p["title"].as_str().filter(|t| !t.trim().is_empty())
                        .or(p["text"].as_str()).unwrap_or("").lines().next().unwrap_or(""),
                    "publishedAt": p["publishedAt"],
                    "visibility": p["visibility"],
                    "metrics": p["metrics"],
                    "category": categories.get(&id).cloned().unwrap_or(Value::Null),
                })
            })
            .collect();
        out.insert(a.platform.clone(), json!({ "day": day, "posts": posts }));
    }
    json!({ "platforms": out })
}

/// Per platform: views of the posts that went out on each of the last 7
/// days (oldest first), the 30-day median and the 7-day collect rate; and
/// the three most-viewed posts of the last 30 days across platforms.
pub fn stats(ops: &Ops, plan: &PlanConfig, now: chrono::DateTime<chrono::Utc>) -> (Value, Value) {
    let mut stats = serde_json::Map::new();
    let mut best: Vec<(u64, Value)> = Vec::new();
    for a in plan.accounts() {
        let snap = ops.snapshot(&a);
        let (day, posts) = snap.posts.unwrap_or_else(|| {
            let (day, posts) = latest_file(ops.root(), plan, &a.platform);
            (day, Arc::new(posts))
        });
        let local = |t: chrono::DateTime<chrono::Utc>| t.with_timezone(&chrono::Local).date_naive();
        let age = |p: &Value| published(p).map(|t| (local(now) - local(t)).num_days());
        let mut total = 0;
        let mut top = Vec::new();
        let mut by_day = [0u64; 7];
        let (mut v7, mut c7) = (0u64, 0u64);
        let mut month: Vec<u64> = Vec::new();
        for p in posts.iter() {
            // Posts hidden on the account (made private) are not its numbers now.
            if p["visibility"].as_str().is_some_and(|v| v != "public") {
                continue;
            }
            total += views(p);
            let Some(d) = age(p) else { continue };
            if (0..7).contains(&d) {
                by_day[6 - d as usize] += views(p);
                v7 += views(p);
                c7 += collects(p);
            }
            if (0..30).contains(&d) {
                month.push(views(p));
                top.push((
                    views(p),
                    json!({"title": p["title"].as_str().filter(|s| !s.trim().is_empty()).or(p["text"].as_str()).unwrap_or("")
                            .lines().next().unwrap_or(""),
                           "platform": a.platform, "views": views(p)}),
                ));
            }
        }
        top.sort_by_key(|(v, _)| std::cmp::Reverse(*v));
        top.truncate(3);
        best.extend(top.iter().cloned());
        let top: Vec<_> = top.into_iter().map(|(_, p)| p).collect();
        month.sort_unstable();
        stats.insert(
            a.platform.clone(),
            json!({
                "loading": snap.loading,
                "failed": snap.failed,
                "viewsTotal": (!day.is_empty()).then_some(total),
                "followers": snap.followers.map(|f| f.0),
                "followersDelta30d": snap.followers.and_then(|f| f.1),
                "best": top,
                "views7d": if day.is_empty() { vec![] } else { by_day.to_vec() },
                "median30d": month.get(month.len() / 2).copied().unwrap_or(0),
                "collectRate7d": if v7 == 0 { 0.0 } else { c7 as f64 / v7 as f64 },
            }),
        );
    }
    best.sort_by(|a, b| b.0.cmp(&a.0));
    let best: Vec<Value> = best.into_iter().take(3).map(|(_, v)| v).collect();
    (Value::Object(stats), json!(best))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn direction_of(journal: &str) -> String {
        let dir = tempfile::tempdir().unwrap();
        let plan = PlanConfig {
            name: "qz".into(),
            ..PlanConfig::default()
        };
        let p = super::super::plan_dir(dir.path(), "qz");
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("journal.md"), journal).unwrap();
        direction(dir.path(), &plan)["text"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn direction_keeps_the_list_under_a_line_ending_in_a_colon() {
        let text = direction_of(
            "今天的方向：三类每天各 1 条。依据：\n- 国际局势中位 2190\n- 真假之谜收藏率最高\n\n## 别的\n",
        );
        assert_eq!(
            text,
            "三类每天各 1 条。依据：\n国际局势中位 2190\n真假之谜收藏率最高"
        );
    }

    #[test]
    fn direction_on_one_line_stays_one_line() {
        assert_eq!(
            direction_of("今天的方向：只做历史\n- 不是它的\n"),
            "只做历史"
        );
    }
}
