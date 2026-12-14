//! Which hot news to make: DeepSeek groups the lines into events, scores
//! them and writes the chosen one's brief and copy; whether an event may be
//! made at all is decided here, in code.

use super::feeds::Headline;
use crate::serve::ops::{HotRecord, PlatformCopy};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

/// What the judge is shown.
#[derive(Debug, Clone, Default)]
pub struct JudgeInput {
    pub headlines: Vec<Headline>,
    /// The plan's positioning, its rules included.
    pub positioning: String,
    /// Events judged lately: same news keeps its key, made ones are not made again.
    pub log: Vec<HotRecord>,
    /// Titles of the creation projects of the last few days (the user's own too).
    pub recent_projects: Vec<String>,
    pub today: String,
}

/// One event as the judge sees it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Event {
    pub key: String,
    pub title: String,
    /// Indexes into the input's headlines.
    pub headlines: Vec<usize>,
    pub score: u32,
    pub why: String,
    /// The official or authoritative source that confirms it, if any.
    pub confirmed_by: String,
    /// Why it must not be made (rumour, Chinese politics, made already…).
    pub skip: String,
    pub topic: String,
    pub brief: String,
    pub copy: BTreeMap<String, PlatformCopy>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Verdict {
    pub events: Vec<Event>,
}

pub type Judge = Arc<
    dyn Fn(JudgeInput) -> Pin<Box<dyn Future<Output = Result<Verdict, String>> + Send>>
        + Send
        + Sync,
>;

/// An event scoring under this is not made.
pub const MIN_SCORE: u32 = 70;

/// The lists an event's lines come from.
pub fn sources(e: &Event, input: &JudgeInput) -> BTreeSet<&'static str> {
    e.headlines
        .iter()
        .filter_map(|&i| input.headlines.get(i))
        .map(|h| h.source)
        .collect()
}

/// The best event that may be made: scores high enough, nothing against
/// it, confirmed (on two lists, or by an authority), not made before, and
/// with a brief to make it from.
pub fn pick<'a>(v: &'a Verdict, input: &JudgeInput) -> Option<&'a Event> {
    v.events
        .iter()
        .filter(|e| e.score >= MIN_SCORE && e.skip.trim().is_empty())
        .filter(|e| sources(e, input).len() >= 2 || !e.confirmed_by.trim().is_empty())
        .filter(|e| {
            !input
                .log
                .iter()
                .any(|r| r.key == e.key && r.decision == "made")
        })
        .filter(|e| !e.topic.trim().is_empty() && !e.brief.trim().is_empty())
        .filter(|e| made_already(e, &input.recent_projects).is_none())
        .max_by_key(|e| e.score)
}

/// Two-character pieces of the Han / letter / digit runs of `s`.
fn pairs(s: &str) -> BTreeSet<(char, char)> {
    let chars: Vec<char> = s.chars().filter(|c| c.is_alphanumeric()).collect();
    chars.windows(2).map(|w| (w[0], w[1])).collect()
}

/// The recent project or scheduled item an event looks like, whatever the
/// model said: they share at least 3 two-character pieces, and at least 40%
/// of the shorter one's.
pub fn made_already<'a>(e: &Event, recent: &'a [String]) -> Option<&'a String> {
    let names = [&e.key, &e.title, &e.topic];
    recent.iter().find(|r| {
        let theirs = pairs(r);
        names.iter().any(|n| {
            let ours = pairs(n);
            let shared = ours.intersection(&theirs).count();
            let shorter = ours.len().min(theirs.len()).max(1);
            shared >= 3 && shared * 10 >= shorter * 4
        })
    })
}

/// What the judge is asked.
pub fn prompt(input: &JudgeInput) -> String {
    let lines: Vec<String> = input
        .headlines
        .iter()
        .enumerate()
        .map(|(i, h)| format!("{i}. [{}] {} {} {}", h.source, h.title, h.heat, h.url))
        .collect();
    let log: Vec<String> = input
        .log
        .iter()
        .map(|r| format!("- {}（{}，{}）", r.key, r.title, r.decision))
        .collect();
    let projects: Vec<String> = input
        .recent_projects
        .iter()
        .map(|p| format!("- {p}"))
        .collect();
    format!(
        r#"你是短视频账号的热点编辑。今天是 {today}。账号定位：
{positioning}

下面是此刻几个热榜上的条目（编号. [来源] 标题 热度 链接）：
{lines}

最近判过的事件（同一件事必须沿用这里的 key）：
{log}

最近几天已经做过或正在做的视频（同一件事不要再做）：
{projects}

任务：
1. 把条目按事件归并：同一件事的不同说法算一件。key 用简短的中文事件名；最近判过的同一件事沿用原来的 key。
2. 给每个事件打 0–100 分：看有没有反差、有没有争议、大家会不会聊，和账号定位合不合；同时上了好几个榜的加分。
3. 这些情况在 skip 里写明原因（照样打分）：只是网传、爆料，没有官方或权威媒体确认的；沾中国当代政治的；上面「已经做过」里有同一件事的。confirmed_by 写确认它的官方或权威媒体，没有就留空。
4. 只给分最高、而且不该 skip 的那一件写：
   - topic：视频题目；
   - brief：像用户平时把快讯贴给剪辑那样写——消息原文要点和出处链接，然后写「做 10 分钟左右，讲来龙去脉、背景和争议点，标清哪些已确认、哪些还在传；画面避开血腥」；
   - copy：{{"channels": {{"title": 视频号短标题 15 字以内，尽量用数字和问句, "desc": 正文带 #话题}}, "douyin": {{"title": 抖音标题, "desc": 正文带 #话题}}}}。
5. 不要调用任何工具，不要上网查证，也不要分步骤思考出声：只根据上面给出的条目和你已知的背景直接判断，一次回完。
6. 只输出 JSON：{{"events": [{{"key", "title", "headlines": [编号], "score", "why", "confirmed_by", "skip", "topic", "brief", "copy"}}]}}，不要别的文字。"#,
        today = input.today,
        positioning = input.positioning,
        lines = lines.join("\n"),
        log = if log.is_empty() {
            "（无）".into()
        } else {
            log.join("\n")
        },
        projects = if projects.is_empty() {
            "（无）".into()
        } else {
            projects.join("\n")
        },
    )
}

/// The judge on amux's own model call (`deepseek_json`: DeepSeek, or bp's
/// model when `AGENT_MONITOR_LLM_VIA_BP` is set), off the async runtime.
pub fn deepseek_judge() -> Judge {
    Arc::new(move |input: JudgeInput| {
        Box::pin(async move {
            let user = prompt(&input);
            let v = tokio::task::spawn_blocking(move || {
                crate::serve::server::llm::deepseek_json(
                    "你是热点编辑。不要调用任何工具，直接只输出要求的 JSON。",
                    &user,
                    std::time::Duration::from_secs(240),
                )
            })
            .await
            .map_err(|e| e.to_string())??;
            serde_json::from_value(v).map_err(|e| format!("模型回的 JSON 不对：{e}"))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::ops::HotRecord;

    fn h(source: &'static str, title: &str) -> Headline {
        Headline {
            source,
            title: title.into(),
            url: "https://x".into(),
            heat: String::new(),
        }
    }

    fn input() -> JudgeInput {
        JudgeInput {
            headlines: vec![
                h("toutiao", "华人厨师遭围殴致死为何引发全美震动"),
                h("baidu", "特朗普回应华人厨师被殴身亡"),
                h("toutiao", "某地网传一件事"),
            ],
            positioning: "一口气讲清楚。不讲中国当代政治".into(),
            log: vec![],
            recent_projects: vec!["美国华人厨师纽约遇害".into()],
            today: "2026-12-07".into(),
        }
    }

    fn ev(key: &str, headlines: Vec<usize>, score: u32) -> Event {
        Event {
            key: key.into(),
            title: key.into(),
            headlines,
            score,
            why: "反差".into(),
            confirmed_by: String::new(),
            skip: String::new(),
            topic: "题目".into(),
            brief: "要求".into(),
            copy: Default::default(),
        }
    }

    fn pick_one(events: Vec<Event>, input: &JudgeInput) -> Option<String> {
        let v = Verdict { events };
        pick(&v, input).map(|e| e.key.clone())
    }

    #[test]
    fn one_source_and_no_confirmation_is_not_eligible() {
        assert_eq!(pick_one(vec![ev("网传", vec![2], 95)], &input()), None);
        assert_eq!(
            pick_one(vec![ev("网传", vec![0, 2], 95)], &input()),
            None,
            "two toutiao lines are one source"
        );
    }

    #[test]
    fn two_sources_or_an_authority_confirms() {
        assert_eq!(
            pick_one(vec![ev("厨师", vec![0, 1], 80)], &input()),
            Some("厨师".into())
        );
        let mut one = ev("网传", vec![2], 80);
        one.confirmed_by = "新华社".into();
        assert_eq!(pick_one(vec![one], &input()), Some("网传".into()));
    }

    #[test]
    fn below_the_line_or_skipped_is_not_eligible() {
        assert_eq!(
            pick_one(vec![ev("厨师", vec![0, 1], MIN_SCORE - 1)], &input()),
            None
        );
        let mut skipped = ev("厨师", vec![0, 1], 95);
        skipped.skip = "国内政治".into();
        assert_eq!(pick_one(vec![skipped], &input()), None);
        let mut no_brief = ev("厨师", vec![0, 1], 95);
        no_brief.brief = String::new();
        assert_eq!(pick_one(vec![no_brief], &input()), None);
    }

    #[test]
    fn an_event_already_logged_is_not_eligible() {
        let mut i = input();
        i.log.push(HotRecord {
            key: "厨师".into(),
            decision: "made".into(),
            ..Default::default()
        });
        assert_eq!(pick_one(vec![ev("厨师", vec![0, 1], 95)], &i), None);
        i.log[0].decision = "skipped".into();
        assert_eq!(
            pick_one(vec![ev("厨师", vec![0, 1], 95)], &i),
            Some("厨师".into())
        );
    }

    #[test]
    fn news_the_user_already_made_is_not_eligible_whatever_the_model_says() {
        // input() has the user's own 「美国华人厨师纽约遇害」 among recent projects.
        let mut chef = ev("纽约华人厨师遇害", vec![0, 1], 88);
        chef.title = "纽约华人厨师梁杰财地铁遇袭身亡，特朗普、纽约市长回应".into();
        chef.topic = "一个华人厨师死在纽约地铁，为什么惊动了特朗普和总领馆？".into();
        assert_eq!(pick_one(vec![chef], &input()), None);
        let mut i = input();
        i.recent_projects = vec!["（2026-12-08 排期）纽约华人厨师遇害始末".into()];
        let mut chef = ev("纽约华人厨师遇害", vec![0, 1], 88);
        chef.title = "纽约华人厨师梁杰财地铁遇袭身亡".into();
        assert_eq!(pick_one(vec![chef], &i), None, "scheduled already");
    }

    #[test]
    fn unrelated_news_is_not_taken_for_made() {
        let mut show = ev("珠海航展", vec![0, 1], 80);
        show.title = "珠海航展开幕，歼-35A 首次公开飞行".into();
        show.topic = "珠海航展为什么不怕泄密？".into();
        assert_eq!(pick_one(vec![show], &input()), Some("珠海航展".into()));
    }

    #[test]
    fn the_highest_eligible_wins() {
        let got = pick_one(
            vec![
                ev("甲", vec![0, 1], 85),
                ev("乙", vec![0, 1], 92),
                ev("丙", vec![2], 99),
            ],
            &input(),
        );
        assert_eq!(got, Some("乙".into()));
    }

    #[test]
    fn indexes_past_the_list_count_for_nothing() {
        assert_eq!(pick_one(vec![ev("厨师", vec![0, 9], 95)], &input()), None);
    }

    #[test]
    fn the_prompt_carries_positioning_projects_and_log() {
        let mut i = input();
        i.log.push(HotRecord {
            key: "巴菲特去世".into(),
            decision: "made".into(),
            ..Default::default()
        });
        let p = prompt(&i);
        for want in [
            "不讲中国当代政治",
            "美国华人厨师纽约遇害",
            "巴菲特去世",
            "华人厨师遭围殴致死为何引发全美震动",
            "中国当代政治",
            "15 字",
            "不要调用任何工具",
            "10 分钟",
        ] {
            assert!(p.contains(want), "missing {want}");
        }
    }

    /// The real lists judged by the real DeepSeek, for a look:
    /// `cargo test hot::judge::tests::live -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live() {
        crate::config::load_env_file();
        let headlines: Vec<Headline> = super::super::feeds::fetch_all(&reqwest::Client::new())
            .await
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        let input = JudgeInput {
            headlines,
            positioning: "一口气讲清楚：用十几分钟把一个大家听过但说不清的大事讲明白。不讲中国当代政治，避开血腥和枪炮特写。".into(),
            log: vec![],
            recent_projects: vec![],
            today: "2026-12-07".into(),
        };
        let v = deepseek_judge()(input.clone()).await.unwrap();
        let mut events = v.events.clone();
        events.sort_by_key(|e| std::cmp::Reverse(e.score));
        for e in events.iter().take(12) {
            println!(
                "{:3} {} 源{:?} 确认:{} skip:{} — {}",
                e.score,
                e.title,
                sources(e, &input),
                e.confirmed_by,
                e.skip,
                e.why
            );
        }
        if let Some(e) = pick(&v, &input) {
            println!("\n选中：{}\n{}\n{:?}", e.topic, e.brief, e.copy);
        }
    }

    #[test]
    fn a_verdict_parses_from_the_model_json() {
        let v: Verdict = serde_json::from_str(
            r#"{"events": [{"key": "厨师", "title": "华人厨师遇害", "headlines": [0, 1], "score": 88, "why": "反差",
                "topic": "t", "brief": "b", "copy": {"channels": {"title": "短", "desc": "d"}}},
               {"key": "网传", "title": "x", "headlines": [2], "score": 40, "why": "", "skip": "没坐实"}]}"#,
        )
        .unwrap();
        assert_eq!(v.events.len(), 2);
        assert_eq!(v.events[0].copy["channels"].title, "短");
        assert_eq!(v.events[1].skip, "没坐实");
        assert!(v.events[1].confirmed_by.is_empty());
    }
}
