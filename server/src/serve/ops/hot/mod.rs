//! 热点雷达: every few minutes it reads the hot lists, has the day's
//! biggest confirmed news judged, and gives a plan that takes hot items
//! (`hot = true`) one hot video, made and posted at once.

pub mod feeds;
pub mod judge;

use super::{HotInfo, HotRecord, Item, ItemStatus, Ops, PlanConfig};
use crate::serve::creation::index;
use feeds::Headline;
use judge::{pick, sources, Event, Judge, JudgeInput, Verdict};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

/// Every hot list, each its own result.
pub type Feeds = Arc<
    dyn Fn() -> Pin<Box<dyn Future<Output = Vec<Result<Vec<Headline>, String>>> + Send>>
        + Send
        + Sync,
>;

/// Judged events are remembered this long.
const LOG_DAYS: i64 = 3;
/// Projects this recent are shown to the judge as made already.
const RECENT_DAYS: u64 = 3;
const TIME: &str = "%Y-%m-%dT%H:%M";

pub struct Radar {
    ops: Ops,
    feeds: Feeds,
    judge: Judge,
    /// The lines judged last time: the same lists are not judged again.
    last: Mutex<Vec<String>>,
    /// Judge calls failed in a row; the user hears of it at `TELL_AFTER`.
    misses: std::sync::atomic::AtomicU32,
}

/// The model sometimes misses a turn; only this many in a row are told.
const TELL_AFTER: u32 = 3;

impl Radar {
    pub fn new(ops: Ops, feeds: Feeds, judge: Judge) -> Self {
        Radar {
            ops,
            feeds,
            judge,
            last: Mutex::new(Vec::new()),
            misses: std::sync::atomic::AtomicU32::new(0),
        }
    }

    /// One look: read the lists, and for each plan that takes hot items and
    /// has none going today, have them judged and start the pick.
    pub async fn scan(&self, now: chrono::DateTime<chrono::Local>) {
        let plans: Vec<PlanConfig> = super::plans(self.ops.root())
            .into_iter()
            .filter(|p| p.hot)
            .collect();
        if plans.is_empty() {
            return;
        }
        let today = now.format("%Y-%m-%d").to_string();
        let mut headlines: Vec<Headline> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        for r in (self.feeds)().await {
            match r {
                Ok(list) => headlines.extend(list),
                Err(e) => errors.push(e),
            }
        }
        if headlines.is_empty() {
            for plan in &plans {
                let first = self.ops.with_state(&plan.name, |st| {
                    let first = st.hot_feeds_warned.as_deref() != Some(today.as_str());
                    st.hot_feeds_warned = Some(today.clone());
                    first
                });
                if first {
                    self.ops.mgr().notify(
                        &plan.product,
                        &format!("热点雷达连不上热榜：{}", errors.join("；")),
                        "",
                    );
                }
            }
            return;
        }
        let lines: Vec<String> = headlines
            .iter()
            .map(|h| format!("{}|{}", h.source, h.title))
            .collect();
        if *self.last.lock().unwrap_or_else(|e| e.into_inner()) == lines {
            return;
        }
        let mut judged = false;
        for plan in &plans {
            if self.scan_plan(plan, &headlines, now).await {
                judged = true;
            }
        }
        if judged {
            *self.last.lock().unwrap_or_else(|e| e.into_inner()) = lines;
        }
    }

    /// One plan's turn; true when the judge answered.
    async fn scan_plan(
        &self,
        plan: &PlanConfig,
        headlines: &[Headline],
        now: chrono::DateTime<chrono::Local>,
    ) -> bool {
        let today = now.format("%Y-%m-%d").to_string();
        let stamp = now.format(TIME).to_string();
        let oldest = (now - chrono::Duration::days(LOG_DAYS))
            .format(TIME)
            .to_string();
        self.ops
            .with_state(&plan.name, |st| st.hot_log.retain(|r| r.at >= oldest));
        let st = self.ops.state(&plan.name);
        let todays: Vec<&Item> = st
            .items
            .values()
            .filter(|d| d.is_hot() && d.date == today)
            .collect();
        // One a day; one that failed or ran out of time leaves room,
        // unless some of it went out.
        let holds = |d: &&Item| {
            d.status != ItemStatus::Failed
                || d.posts.values().any(|p| {
                    matches!(
                        p.status,
                        ItemStatus::Posting | ItemStatus::Posted | ItemStatus::Unclear
                    )
                })
        };
        if todays.iter().any(holds) {
            return false;
        }
        let input = JudgeInput {
            headlines: headlines.to_vec(),
            positioning: plan.positioning.clone(),
            log: st.hot_log.clone(),
            recent_projects: recent_projects(&self.ops, &plan.name, &today, now),
            today: today.clone(),
        };
        let verdict: Verdict = match (self.judge)(input.clone()).await {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[hot] {}: {e}", plan.name);
                use std::sync::atomic::Ordering;
                if self.misses.fetch_add(1, Ordering::SeqCst) + 1 < TELL_AFTER {
                    return false;
                }
                let first = self.ops.with_state(&plan.name, |st| {
                    let first = st.hot_judge_warned.as_deref() != Some(today.as_str());
                    st.hot_judge_warned = Some(today.clone());
                    first
                });
                if first {
                    self.ops
                        .mgr()
                        .notify(&plan.product, &format!("热点雷达判断不了：{e}"), "");
                }
                return false;
            }
        };
        self.misses.store(0, std::sync::atomic::Ordering::SeqCst);
        let chosen: Option<Event> = pick(&verdict, &input).cloned();
        let copy_err = chosen
            .as_ref()
            .and_then(|e| super::days::check_copy(plan, &e.copy).err());
        let made = chosen.as_ref().filter(|_| copy_err.is_none());
        self.ops.with_state(&plan.name, |st| {
            for e in &verdict.events {
                let is_chosen = chosen.as_ref().is_some_and(|c| c.key == e.key);
                let same = judge::made_already(e, &input.recent_projects);
                let (decision, why) = match (is_chosen, &copy_err) {
                    (true, None) => ("made", e.why.clone()),
                    (true, Some(err)) => ("skipped", format!("文案不合规：{err}")),
                    _ if !e.skip.trim().is_empty() => ("skipped", e.skip.clone()),
                    _ if same.is_some() => (
                        "skipped",
                        format!("和「{}」是同一件事", same.map(String::as_str).unwrap_or("")),
                    ),
                    _ => ("skipped", e.why.clone()),
                };
                let record = HotRecord {
                    key: e.key.clone(),
                    title: e.title.clone(),
                    at: stamp.clone(),
                    score: e.score,
                    decision: decision.into(),
                    why,
                };
                match st.hot_log.iter_mut().find(|r| r.key == e.key) {
                    // What was made stays made.
                    Some(r) if r.decision == "made" => {}
                    Some(r) => *r = record,
                    None => st.hot_log.push(record),
                }
            }
        });
        let Some(e) = made else {
            return true;
        };
        let info = HotInfo {
            found_at: stamp,
            sources: sources(e, &input).into_iter().map(String::from).collect(),
            links: e
                .headlines
                .iter()
                .filter_map(|&i| input.headlines.get(i))
                .map(|h| h.url.clone())
                .collect(),
            why: e.why.clone(),
        };
        let mut item = Item::hot(&today, todays.len() as u32 + 1, &e.topic, info);
        item.brief = e.brief.clone();
        item.copy = e.copy.clone();
        self.ops.with_state(&plan.name, |st| {
            st.items.insert(item.id.clone(), item);
        });
        self.ops.mgr().notify(
            &plan.product,
            &format!("热点开做：「{}」（{}）", e.topic, e.why),
            "",
        );
        self.ops.start_hot();
        true
    }
}

/// What is made or on its way already: titles of the creation projects
/// touched in the last few days (the user's own too), and the plan's
/// regular items still to come.
fn recent_projects(
    ops: &Ops,
    plan: &str,
    today: &str,
    now: chrono::DateTime<chrono::Local>,
) -> Vec<String> {
    let since =
        std::time::SystemTime::from(now) - std::time::Duration::from_secs(RECENT_DAYS * 24 * 3600);
    let touched = |p: &std::path::Path| {
        [p.to_path_buf(), p.join("brief.md")].iter().any(|f| {
            std::fs::metadata(f)
                .and_then(|m| m.modified())
                .is_ok_and(|t| t >= since)
        })
    };
    let mut out: Vec<String> = index::list_projects(ops.root())
        .into_iter()
        .filter(|p| touched(&p.dir))
        .map(|p| index::title(&p.dir))
        .filter(|t| !t.is_empty())
        .collect();
    for d in ops.state(plan).items.values() {
        if d.is_hot() || d.date.as_str() < today {
            continue;
        }
        let line = [d.topic.as_str(), d.title()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" / ");
        if !line.is_empty() {
            out.push(format!("（{} 排期）{line}", d.date));
        }
    }
    out
}

/// Look every `TICK_EVERY` for as long as amux serves.
pub fn spawn_radar(ops: Ops) -> tokio::task::JoinHandle<()> {
    let client = reqwest::Client::new();
    let feeds: Feeds = Arc::new(move || {
        let client = client.clone();
        Box::pin(async move { feeds::fetch_all(&client).await })
    });
    let judge = judge::model_judge(ops.mgr().config().clone());
    let radar = Radar::new(ops, feeds, judge);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(super::TICK_EVERY);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            radar.scan(chrono::Local::now()).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::shushu::fake::{fake, text};
    use crate::serve::ops::routes::tests::{serve_full, Srv};
    use crate::serve::ops::{HotRecord, Item, ItemStatus, PlatformCopy};
    use chrono::TimeZone;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct Fx {
        s: Srv,
        _dir: tempfile::TempDir,
        sent: Arc<Mutex<Vec<String>>>,
        lists: Arc<Mutex<Vec<Result<Vec<Headline>, String>>>>,
        fetched: Arc<AtomicUsize>,
        judged: Arc<AtomicUsize>,
        seen: Arc<Mutex<Option<JudgeInput>>>,
        verdict: Arc<Mutex<Verdict>>,
    }

    fn h(source: &'static str, title: &str) -> Headline {
        Headline {
            source,
            title: title.into(),
            url: format!("https://{source}/1"),
            heat: String::new(),
        }
    }

    fn news() -> Vec<Result<Vec<Headline>, String>> {
        vec![
            Ok(vec![h("toutiao", "华人厨师遭围殴致死为何引发全美震动")]),
            Ok(vec![h("baidu", "特朗普回应华人厨师被殴身亡")]),
        ]
    }

    fn chef() -> Event {
        Event {
            key: "纽约华人厨师遇害".into(),
            title: "纽约华人厨师遇害".into(),
            headlines: vec![0, 1],
            score: 92,
            why: "反差".into(),
            topic: "一个厨师之死为何惊动全美".into(),
            brief: "消息原文……做 10 分钟左右".into(),
            copy: [
                ("douyin", "华人厨师之死惊动全美"),
                ("channels", "一个厨师之死，为何惊动全美？"),
            ]
            .into_iter()
            .map(|(p, t)| {
                (
                    p.to_string(),
                    PlatformCopy {
                        title: t.into(),
                        desc: "正文 #话题".into(),
                    },
                )
            })
            .collect(),
            ..Default::default()
        }
    }

    async fn setup(hot: bool) -> (Fx, Radar) {
        let dir = tempfile::tempdir().unwrap();
        let bp = dir.path().join("bp.sh");
        std::fs::write(
            &bp,
            "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"agent_end\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&bp, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (url, _) = fake(|_, _| text(json!([]))).await;
        let sent: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let notifier: crate::serve::creation::runner::Notifier =
            Arc::new(move |_t: &str, body: &str, _p: &str| log.lock().unwrap().push(body.into()));
        let s = serve_full(bp.display().to_string(), Some(url), notifier).await;
        s.post(
            "/api/ops/plans",
            json!({"name": "qz", "product": "全占说", "template": "p-x",
                "positioning": "一口气讲清楚。不讲中国当代政治",
                "accounts": [
                    {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                    {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
                "perDay": 1, "autoPublish": true, "hot": hot,
                "slots": {"weekday": ["12:00"], "weekend": ["12:00"]}}),
        )
        .send()
        .await
        .unwrap();
        assert!(
            crate::serve::ops::load_plan(s.ops.root(), "qz").is_some_and(|p| p.hot == hot),
            "plan saved"
        );
        let lists = Arc::new(Mutex::new(news()));
        let fetched = Arc::new(AtomicUsize::new(0));
        let judged = Arc::new(AtomicUsize::new(0));
        let seen: Arc<Mutex<Option<JudgeInput>>> = Arc::new(Mutex::new(None));
        let verdict = Arc::new(Mutex::new(Verdict {
            events: vec![chef()],
        }));
        let (l, f) = (lists.clone(), fetched.clone());
        let feeds: Feeds = Arc::new(move || {
            f.fetch_add(1, Ordering::SeqCst);
            let out = l.lock().unwrap().clone();
            Box::pin(async move { out })
        });
        let (j, sn, v) = (judged.clone(), seen.clone(), verdict.clone());
        let judge: Judge = Arc::new(move |input: JudgeInput| {
            j.fetch_add(1, Ordering::SeqCst);
            *sn.lock().unwrap() = Some(input);
            let out = v.lock().unwrap().clone();
            Box::pin(async move { Ok(out) })
        });
        let radar = Radar::new(s.ops.clone(), feeds, judge);
        (
            Fx {
                s,
                _dir: dir,
                sent,
                lists,
                fetched,
                judged,
                seen,
                verdict,
            },
            radar,
        )
    }

    fn at(h: u32, m: u32) -> chrono::DateTime<chrono::Local> {
        chrono::Local
            .with_ymd_and_hms(2026, 12, 7, h, m, 0)
            .unwrap()
    }

    fn told(fx: &Fx, word: &str) -> usize {
        fx.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|b| b.contains(word))
            .count()
    }

    fn hot_items(fx: &Fx) -> Vec<Item> {
        fx.s.ops
            .state("qz")
            .items
            .into_values()
            .filter(|d| d.is_hot())
            .collect()
    }

    #[tokio::test]
    async fn an_eligible_event_becomes_todays_hot_item() {
        let (fx, radar) = setup(true).await;
        radar.scan(at(13, 40)).await;
        let it = &fx.s.ops.state("qz").items["2026-12-07#hot"];
        assert_eq!(it.topic, "一个厨师之死为何惊动全美");
        assert_eq!(it.brief, "消息原文……做 10 分钟左右");
        assert_eq!(it.copy["channels"].title, "一个厨师之死，为何惊动全美？");
        let info = it.hot.as_ref().unwrap();
        assert_eq!(info.found_at, "2026-12-07T13:40");
        assert_eq!(
            info.sources,
            vec!["baidu".to_string(), "toutiao".to_string()]
        );
        assert_eq!(told(&fx, "热点开做"), 1);
        let log = fx.s.ops.state("qz").hot_log;
        assert!(log
            .iter()
            .any(|r| r.key == "纽约华人厨师遇害" && r.decision == "made"));
    }

    #[tokio::test]
    async fn one_hot_item_a_day() {
        let (fx, radar) = setup(true).await;
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::hot("2026-12-07", 1, "早上的", Default::default());
            d.status = ItemStatus::Posted;
            st.items.insert(d.id.clone(), d);
        });
        radar.scan(at(13, 40)).await;
        assert_eq!(fx.judged.load(Ordering::SeqCst), 0);
        assert_eq!(hot_items(&fx).len(), 1);
    }

    #[tokio::test]
    async fn a_hot_item_that_went_out_somewhere_holds_the_day() {
        let (fx, radar) = setup(true).await;
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::hot("2026-12-07", 1, "早上的", Default::default());
            d.status = ItemStatus::Failed;
            d.posts.insert(
                "channels".into(),
                crate::serve::ops::PlatformPost {
                    due: "2026-12-07T09:00".into(),
                    status: ItemStatus::Posted,
                    account_id: "channels:2".into(),
                    nickname: "全占说".into(),
                    publication: None,
                    url: None,
                    error: None,
                    retries: 0,
                },
            );
            st.items.insert(d.id.clone(), d);
        });
        radar.scan(at(13, 40)).await;
        assert_eq!(fx.judged.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_judge_that_cannot_answer_is_told_once_a_day() {
        let (fx, _) = setup(true).await;
        let feeds: Feeds = Arc::new(|| Box::pin(async { news() }));
        let judge: Judge = Arc::new(|_| Box::pin(async { Err("bp：no provider".to_string()) }));
        let radar = Radar::new(fx.s.ops.clone(), feeds, judge);
        radar.scan(at(13, 40)).await;
        radar.scan(at(13, 45)).await;
        assert_eq!(
            told(&fx, "热点雷达判断不了"),
            0,
            "a miss or two is retried quietly"
        );
        radar.scan(at(13, 50)).await;
        radar.scan(at(13, 55)).await;
        assert_eq!(told(&fx, "热点雷达判断不了"), 1);
    }

    #[tokio::test]
    async fn the_judge_sees_what_is_scheduled() {
        let (fx, radar) = setup(true).await;
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::planned("2026-12-08", 1, "纽约厨师案的来龙去脉");
            d.copy.insert(
                "channels".into(),
                PlatformCopy {
                    title: "厨师案为何震动全美？".into(),
                    desc: String::new(),
                },
            );
            st.items.insert(d.id.clone(), d);
        });
        fx.verdict.lock().unwrap().events.clear();
        radar.scan(at(13, 40)).await;
        let input = fx.seen.lock().unwrap().clone().unwrap();
        assert!(
            input
                .recent_projects
                .iter()
                .any(|t| t.contains("纽约厨师案的来龙去脉")),
            "{:?}",
            input.recent_projects
        );
    }

    #[tokio::test]
    async fn a_failed_hot_item_frees_the_day() {
        let (fx, radar) = setup(true).await;
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::hot("2026-12-07", 1, "早上的", Default::default());
            d.status = ItemStatus::Failed;
            st.items.insert(d.id.clone(), d);
        });
        radar.scan(at(13, 40)).await;
        assert!(fx.s.ops.state("qz").items.contains_key("2026-12-07#hot2"));
    }

    #[tokio::test]
    async fn unchanged_headlines_skip_the_judge() {
        let (fx, radar) = setup(true).await;
        fx.verdict.lock().unwrap().events.clear();
        radar.scan(at(13, 40)).await;
        radar.scan(at(13, 45)).await;
        assert_eq!(fx.fetched.load(Ordering::SeqCst), 2);
        assert_eq!(fx.judged.load(Ordering::SeqCst), 1);
        fx.lists.lock().unwrap()[0] = Ok(vec![h("toutiao", "另一件事")]);
        radar.scan(at(13, 50)).await;
        assert_eq!(fx.judged.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn all_feeds_failing_is_told_once_a_day() {
        let (fx, radar) = setup(true).await;
        *fx.lists.lock().unwrap() = vec![
            Err("今日头条：超时".into()),
            Err("百度热搜：HTTP 403".into()),
        ];
        radar.scan(at(13, 40)).await;
        radar.scan(at(13, 45)).await;
        assert_eq!(told(&fx, "连不上热榜"), 1);
        assert_eq!(fx.judged.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn the_judge_sees_recent_projects_and_the_log() {
        let (fx, radar) = setup(true).await;
        let p = fx.s.ops.root().join("projects/demo/p-20261207-1336");
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("brief.md"), "# 美国华人厨师纽约遇害\n").unwrap();
        fx.s.ops.with_state("qz", |st| {
            st.hot_log.push(HotRecord {
                key: "巴菲特去世".into(),
                at: "2026-12-06T08:00".into(),
                decision: "skipped".into(),
                ..Default::default()
            })
        });
        fx.verdict.lock().unwrap().events.clear();
        radar.scan(at(13, 40)).await;
        let input = fx.seen.lock().unwrap().clone().unwrap();
        assert!(
            input
                .recent_projects
                .iter()
                .any(|t| t == "美国华人厨师纽约遇害"),
            "{:?}",
            input.recent_projects
        );
        assert!(input.log.iter().any(|r| r.key == "巴菲特去世"));
        assert_eq!(input.positioning, "一口气讲清楚。不讲中国当代政治");
        assert_eq!(input.today, "2026-12-07");
    }

    #[tokio::test]
    async fn old_log_lines_go() {
        let (fx, radar) = setup(true).await;
        fx.s.ops.with_state("qz", |st| {
            st.hot_log.push(HotRecord {
                key: "很久以前".into(),
                at: "2026-12-01T08:00".into(),
                decision: "made".into(),
                ..Default::default()
            })
        });
        fx.verdict.lock().unwrap().events.clear();
        radar.scan(at(13, 40)).await;
        assert!(!fx
            .s
            .ops
            .state("qz")
            .hot_log
            .iter()
            .any(|r| r.key == "很久以前"));
    }

    #[tokio::test]
    async fn copy_that_cannot_go_out_is_not_made() {
        let (fx, radar) = setup(true).await;
        fx.verdict.lock().unwrap().events[0]
            .copy
            .get_mut("channels")
            .unwrap()
            .title = "这是一个远远超过视频号短标题字数上限的标题文字".into();
        radar.scan(at(13, 40)).await;
        assert!(hot_items(&fx).is_empty());
        let log = fx.s.ops.state("qz").hot_log;
        assert!(log
            .iter()
            .any(|r| r.key == "纽约华人厨师遇害" && r.decision == "skipped"));
    }

    #[tokio::test]
    async fn news_the_user_is_making_is_logged_as_the_same() {
        let (fx, radar) = setup(true).await;
        let p = fx.s.ops.root().join("projects/demo/p-20261207-1336");
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("brief.md"), "# 美国华人厨师纽约遇害\n").unwrap();
        radar.scan(at(13, 40)).await;
        assert!(hot_items(&fx).is_empty());
        let log = fx.s.ops.state("qz").hot_log;
        let r = log.iter().find(|r| r.key == "纽约华人厨师遇害").unwrap();
        assert_eq!(r.decision, "skipped");
        assert!(r.why.contains("美国华人厨师纽约遇害"), "{}", r.why);
    }

    #[tokio::test]
    async fn plans_without_hot_get_nothing() {
        let (fx, radar) = setup(false).await;
        radar.scan(at(13, 40)).await;
        assert_eq!(fx.fetched.load(Ordering::SeqCst), 0);
        assert!(hot_items(&fx).is_empty());
    }
}
