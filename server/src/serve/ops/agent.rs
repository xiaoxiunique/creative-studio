//! A plan's own agent: one conversation per plan, woken by the user's
//! messages and by the daily work. It owns the plan's files in the video
//! repo; amux reads its `schedule.json` after every run.

use super::{load_plan, OpsMessage, PlanConfig};
use crate::serve::creation::{
    agent::{Agent, Job},
    helper,
};
use std::time::Duration;

/// One agent run may take a while (keyword research, reading code).
const RUN_LIMIT: Duration = Duration::from_secs(40 * 60);

pub enum Ask {
    /// What the user said in the plan's chat.
    Talk(String),
    /// The daily work, once a day after posting time.
    DailyDuty { today: String },
    /// Answer the comments now (the user asked from the phone), nothing else.
    Comments { today: String },
}

fn header(p: &PlanConfig) -> String {
    let dir = format!("operations/{}", p.name);
    format!(
        "[运营计划 {name}] 你是「{product}」小红书账号「{nickname}」的运营，每天 {post_at} 发一条视频笔记（公开）。\n\
         用户定的大方向：{direction}\n\n\
         - {facts}。\n\
         - 你的工作台在 `{dir}/`：`plan.toml` 只读；`journal.md` 是你的工作日志，按天追加；`memory.md` 记下讲过的功能、用过的角度和关键词，别重复；`schedule.json` 是排期；`metrics/` 是每天的数据；`reports/` 放周报。\n\
         - 每天的视频照 `{template}` 项目的做法做（读它的 brief 和仓库 AGENTS.md 里对应 kit 的说明）。视频不用你渲染：App 会按你的排期把每一天建成独立项目、一条条做出来，用户在那条的聊天里审核、确认。\n\
         - 关键词：`bun tools/xhs-keywords.mjs expand <种子词> --out …` 拉小红书下拉联想（越靠前搜的人越多），`measure <词…> --me {nickname} --out …` 看前排笔记有多强、我们排第几。按次扣费，每次加 `--max-cost 1`。不要用 `tools/social-xhs.mjs`。\n\
         - 排期 `{dir}/schedule.json` 是一个 JSON 数组，每天一项：\n\
         `{{\"date\":\"YYYY-MM-DD\",\"topic\":\"讲哪个功能\",\"title\":\"≤20 字，用搜的人自己的说法\",\"titleWhy\":\"一句话：为什么这么起\",\"desc\":\"正文，≤1000 字，结尾 3–5 个 #话题\",\"brief\":\"给做视频的人：讲什么、展示哪个页面和操作、旁白要点、事实出处\",\"queries\":[{{\"q\":\"目标搜索词\",\"suggestRank\":2,\"competition\":\"低 · 前排均 40 赞\",\"inTitle\":true,\"inDesc\":true}}]}}`\n\
         每条列 3–5 个用户会搜、能搜到这篇的词，热度和竞争要有 expand / measure 的依据。只写明天及以后的日期，每天一条；已经确认或发出的日期不要改（改了也不生效）。\n",
        name = p.name,
        product = p.product,
        nickname = p.nickname,
        post_at = p.post_at,
        direction = p.direction,
        facts = p.facts(),
        template = p.template,
    )
}

fn platform_label(p: &str) -> &str {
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

/// Tell the planner which production method and editorial rules to follow.
fn how_videos_are_made(p: &PlanConfig) -> String {
    const NOT_YOURS: &str = "视频不用你做：App 会按你的排期把每一条建成独立项目、一条条做出来。";
    if !p.uses_night_talk() {
        let how = if p.method.is_empty() {
            format!("视频的做法：{}", p.template_instructions())
        } else {
            format!(
                "视频的做法（用户定的，照着做的项目是 `{}`）：{}",
                p.template, p.method
            )
        };
        return format!(
            "- {how} {NOT_YOURS}\n\
             - 选题和标题照定位来，titleWhy 里写清楚为什么选这个、为什么这么起标题。"
        );
    }
    let voice = if p.voice.is_empty() {
        "模板的"
    } else {
        &p.voice
    };
    format!(
        "- 视频照仓库 AGENTS.md 夜航口播间（第 8 节，第一期 `{}`）的做法做，本账号是 3:4 竖版、{voice} 音色、10–20 分钟（读第 8 节和抖音「不用」的素材清单）。{NOT_YOURS}\n\
         - 选题和标题站在中国观众的角度：挑他们知道一点、但不知道全部的事（听过「日本泡沫经济」「CIA」这个词，说不清来龙去脉），用他们自己会追问的问题起标题——比如不写「柏林墙」，写「德国二战战败了，为什么还要在柏林修一堵墙」「柏林墙倒了以后东德人去哪了」。一个光秃秃的名词或冷门专名当标题不行；观众完全没听过的题，要挂在一件他们熟悉的事上讲。titleWhy 里写清楚：观众知道的那一点是什么、好奇的是什么。\n\
         - brief 里的开场写成场景冷开场（用户 2026-11-27 定）：从一个具体的时刻、画面讲起（谁、在哪、那一刻发生了什么、一个细节），20 秒内抛出这期的核心问题，然后直接进第一章。不要写「今天讲 N 件事」「今天就从头捋一遍：……、……、……」这类目录式预告，章节建议只给做视频的人看，不进开场台词。",
        p.template
    )
}

/// The daily duty's step for answering comments; empty where 薯薯 cannot.
fn comments_duty(p: &PlanConfig, today: &str) -> String {
    use super::comments::{has_comments, REPLIES_PER_DAY, REPLY_MAX};
    if !has_comments(p) {
        return String::new();
    }
    let dir = format!("operations/{}", p.name);
    let examples = if p.is_quanzhanshuo() {
        "例子：「土木堡读音是土木pu」→「哈哈对，读 pù，我念错了[捂脸]」；「讲得好」→「谢谢，喜欢就好」；「挖运河」→「也有人提过，就是绕不开伊朗那段，工程量太大了」；「[赞][赞]」→「[赞]」。"
    } else {
        "例子：「讲得好」→「谢谢，喜欢就好」；「[赞][赞]」→「[赞]」。"
    };
    format!(
        "回评论（平台考核评论回复的积极性）：`{dir}/comments/{today}.json` 是最近 7 天作品下还没回过的一级评论（没有这个文件或是空的就跳过）。\
         普通的——夸奖、提问、补充、纠错、表情——每条回一句，贴着评论内容说：谢谢、补一个事实、认下指出的错、说一句下期讲什么。\
         要口语，像 up 主本人刷手机随手回的：短，一句为主，最多两句；可以用「哈哈」「确实」「好嘞」「是的」「没错」这类口头语，可以带一个表情（[赞][捂脸]）。\
         别用客服腔和书面腔：不写「感谢您的支持」「非常感谢您的反馈」「您」「我们会继续努力」「敬请期待」，不用破折号、不连着几个感叹号、不用「此外」「值得一提」。\
         {examples}\
         不争论政治、不站队、不评价国家和人群、不承诺、不带链接和联系方式，每条措辞不一样，别都是「谢谢支持」。\
         政治时事、引战、骂人、广告、看不懂的不回，在 `journal.md` 今天这一节列出来让用户看。\
         回复写进 `{dir}/replies/{today}.json`：`[{{\"platform\":…,\"accountId\":…,\"postId\":…,\"commentId\":…,\"text\":\"…\"}}]`（前四个照 comments 里的 platform / accountId / postId / id 抄，text ≤ {REPLY_MAX} 字），最多 {REPLIES_PER_DAY} 条；App 会一条条间隔着发出去。\n"
    )
}

/// Which slots are shorts and what goes in them; empty without any.
fn shorts_rule(p: &PlanConfig) -> String {
    let mut when = Vec::new();
    for (label, list) in [
        ("工作日", &p.short_slots.weekday),
        ("周末", &p.short_slots.weekend),
    ] {
        if !list.is_empty() {
            when.push(format!("{label} {}", list.join("、")));
        }
    }
    if when.is_empty() {
        return String::new();
    }
    if !p.is_quanzhanshuo() {
        return format!(
            "- {} 发 1–3 分钟短视频，按选题定位选一个适合在短时间内讲清楚的主题。\n",
            when.join("、")
        );
    }
    format!(
        "- {} 那条是 1–3 分钟短视频（用户 2026-11-16 定的，早上发）：从最近表现好的长视频里挑一期，单独讲它最抓人的那一段（brief 里写明是哪个项目），或者一个一口气能讲完的小问题；类别照常从上面选，标题照常用问句加具体数字。\n",
        when.join("、")
    )
}

fn topic_header(p: &PlanConfig) -> String {
    use crate::serve::creation::publish::{DOUYIN_TITLE_MAX, SHORT_TITLE};
    let dir = format!("operations/{}", p.name);
    let accounts: Vec<String> = p
        .accounts()
        .iter()
        .map(|a| format!("{}「{}」", platform_label(&a.platform), a.nickname))
        .collect();
    let copy: Vec<String> = p
        .accounts()
        .iter()
        .map(|a| format!("\"{}\":{{\"title\":\"…\",\"desc\":\"…\"}}", a.platform))
        .collect();
    let slots = p.slots_or_post_at();
    let per_day = p.videos_a_day();
    let evidence = if p.is_quanzhanshuo() {
        "例如「近 30 天『真假之谜』6 条，抖音中位 2400，视频号中位 1400」"
    } else {
        "列出统计时段、题材类别、样本数和各平台的播放中位数"
    };
    format!(
        "[运营选题 {name}] 你是选题「{product}」的运营，账号：{accounts}。每天发 {per_day} 条视频，时段：工作日 {weekday}，周末 {weekend}（一天里按时段先后编 slot 1–{per_day}）。\n\
         定位（用户定的，照这个出题）：{positioning}\n\
         题材类别（只能从这里选）：{categories}\n\n\
         - {facts}。\n\
         - 你的工作台在 `{dir}/`：`plan.toml` 只读；`journal.md` 是工作日志，按天追加；`memory.md` 记讲过的题和角度，别重复；`schedule.json` 是排期；`metrics/<日期>-<平台>.json` 是各平台全部作品的数据（每 6 小时更新）；`categories.json` 记每条已发作品的类别（`{{\"作品 id\": \"类别\"}}`），第一次运行时给已经发过的作品补上，以后每发一条补一条；`reports/` 放周报。\n\
         - 只写 `{dir}/` 下的文件，不要改 `lib/`、`kits/`、`tools/` 这些公共代码。\n\
         {how}\n\
         {shorts}\
         - 标题：抖音标题 ≤ {douyin_max} 字；视频号短标题 {short_min}–{short_max} 字；正文 ≤ 1000 字，结尾 3–5 个 #话题。\n\
         - 排期 `{dir}/schedule.json` 是一个 JSON 数组，每条一项：\n\
         `{{\"date\":\"YYYY-MM-DD\",\"slot\":1,\"category\":\"类别\",\"topic\":\"讲什么\",\"titleWhy\":\"一句话：为什么选这个、为什么这么起标题\",\"brief\":\"给做视频的人：讲什么、主线、要点、事实出处\",\"copy\":{{{copy}}}}}`\n\
         只写明天及以后的日期（用户要今天的，也可以排今天还没到的时段）；已经确认或发出的不要改（改了也不生效）。\n\n\
         看数据的规则：\n\
         1. 分平台看，不要把抖音和视频号加在一起下结论。\n\
         2. 先判断是不是限流，再判断题好不好：被设成仅自己可见 / 好友可见，或者一个平台头 24 小时播放远低于这个号的中位数、另一个平台正常，是限流——只记一笔「这个平台对这类画面 / 说法敏感」，不要因此少做这一类题（限流 App 会单独提醒用户，由用户处理）。两个平台都低、收藏率和完播率也低，才是题不好。\n\
         3. 以最近 7 天和 30 天为主，按类别比平均表现；一个类别少于 {min_samples} 条时只记录，不据此改方向。\n\
         4. 每天留 {explore} 条做新类别或之前表现一般的类别，别越做越窄。\n\
         5. 「今天的方向」必须写出依据，{evidence}。\n",
        name = p.name,
        product = p.product,
        accounts = accounts.join("、"),
        weekday = slots.weekday.join("、"),
        weekend = slots.weekend.join("、"),
        positioning = p.positioning,
        categories = p.categories.join("、"),
        facts = p.facts(),
        how = how_videos_are_made(p),
        shorts = shorts_rule(p),
        douyin_max = DOUYIN_TITLE_MAX,
        short_min = SHORT_TITLE.start(),
        short_max = SHORT_TITLE.end(),
        copy = copy.join(","),
        min_samples = p.min_samples,
        explore = p.explore,
    )
}

pub fn agent_prompt(p: &PlanConfig, ask: &Ask) -> String {
    let dir = format!("operations/{}", p.name);
    if !p.accounts.is_empty() {
        return match ask {
            Ask::Talk(text) => format!(
                "{}\n用户这次说：{text}\n\n照做；改了排期就写回 `{dir}/schedule.json`，并在 `{dir}/journal.md` 记一笔。最后用 1–3 句中文告诉用户你做了什么。",
                topic_header(p)
            ),
            Ask::DailyDuty { today } => {
                let day = |n: u32| {
                    chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d")
                        .map(|d| (d + chrono::Duration::days(n as i64)).format("%Y-%m-%d").to_string())
                        .unwrap_or_default()
                };
                let n = p.videos_a_day();
                // Made ahead: the schedule is kept filled, not planned a day at a time.
                let schedule = if p.plan_ahead > 0 {
                    format!(
                        "排期保持排到 {}：哪天还不满 {n} 条就补上（slot 1–{n}，每天 {} 条探索位），写进 `{dir}/schedule.json`，跟 `memory.md` 里讲过的不重复；已经排好的不动，数据说明某类不行时，只换还没开始做的那几条。",
                        day(p.plan_ahead),
                        p.explore
                    )
                } else {
                    format!(
                        "排明天（{}）的 {n} 条，写进 `{dir}/schedule.json`（slot 1–{n}，其中 {} 条是探索位），跟 `memory.md` 里讲过的不重复。",
                        day(1),
                        p.explore
                    )
                };
                format!(
                    "{}\n今天是 {today}，做每天的功课：\n\
                     1. 读 `{dir}/metrics/` 里最新的各平台数据，补好 `{dir}/categories.json`。\n\
                     2. 按上面的规则看数据，在 `{dir}/journal.md` 追加今天这一节，开头一行写「今天的方向：…」并给出依据。\n\
                     3. {schedule}\n\
                     4. 离上一份周报满 7 天（看 `{dir}/reports/`）就写 `{dir}/reports/{today}.md`：这周发了什么、各平台数据、哪类题有效、下周怎么调。\n\
                     {comments}\
                     最后用 1–3 句中文汇报。",
                    topic_header(p),
                    comments = match comments_duty(p, today) {
                        c if c.is_empty() => c,
                        c => format!("5. {c}"),
                    },
                )
            }
            Ask::Comments { today } => format!(
                "{}\n今天是 {today}，用户让你现在回一下评论，别的功课不用做：\n{}最后用一句中文汇报回了几条、哪些没回。",
                topic_header(p),
                comments_duty(p, today)
            ),
        };
    }
    match ask {
        Ask::Talk(text) => format!(
            "{}\n用户这次说：{text}\n\n照做；改了排期就写回 `{dir}/schedule.json`，并在 `{dir}/journal.md` 记一笔。最后用 1–3 句中文告诉用户你做了什么。",
            header(p)
        ),
        Ask::DailyDuty { today } => format!(
            "{}\n今天是 {today}，做每天的功课：\n\
             1. 读 `{dir}/metrics/{today}.json`（账号已发笔记的浏览、点赞、收藏、评论），对最近发出的笔记的目标搜索词跑一次 `measure --me {nickname}`，记下我们排第几。\n\
             2. 在 `{dir}/journal.md` 追加今天这一节：数据、发现、下一步。\n\
             3. 需要的话调整还没确认的日子（改 `schedule.json`）。\n\
             4. 离上一份周报满 7 天（看 `{dir}/reports/`）就写 `{dir}/reports/{today}.md`：这周发了什么、数据、哪些词有效、下周怎么调。\n\
             5. 明天起排期不足 3 天时，补到 7 天。\n\
             最后用 1–3 句中文汇报。",
            header(p),
            nickname = p.nickname,
        ),
        // Plans that post nowhere have no comments to answer.
        Ask::Comments { .. } => String::new(),
    }
}

impl super::Ops {
    /// The clock gates automation. Only a direct user message may start a
    /// manual turn while it is off, never an MCP callback or a scheduled job.
    pub(super) fn chat(&self, plan: &PlanConfig, text: String) -> Result<(), String> {
        if self.enabled() || self.mgr().config().agent.is_none() || self.mgr().is_demo() {
            return self.say(&plan.name, Ask::Talk(text));
        }
        let prompt = agent_prompt(plan, &Ask::Talk(text.clone()));
        self.turn(
            &plan.name,
            Some(text),
            format!(
            "{prompt}\n运营时钟已关闭，仅回应用户本次请求。不要制作视频、发帖、回复评论或开启时钟。"
        ),
        )
    }

    /// Wake the plan's agent. One run per plan at a time.
    pub fn say(&self, name: &str, ask: Ask) -> Result<(), String> {
        if !self.enabled() {
            return Err("运营时钟已关闭（[ops] enabled = false）".into());
        }
        let plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        let said = match &ask {
            Ask::Talk(text) => Some(text.clone()),
            Ask::DailyDuty { .. } => None,
            Ask::Comments { .. } => Some("回评论".into()),
        };
        self.turn(name, said, agent_prompt(&plan, &ask))
    }

    /// One agent run for `key`'s conversation: the user's words (if any) and
    /// a working reply go in now, the reply is filled in when the agent is done.
    fn turn(&self, key: &str, said: Option<String>, prompt: String) -> Result<(), String> {
        {
            let mut busy = self
                .inner
                .agent_busy
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if !busy.insert(key.to_string()) {
                return Err("它正在干活，等这一轮做完".into());
            }
        }
        let now = crate::serve::server::now_iso();
        self.with_state(key, |st| {
            if let Some(text) = &said {
                st.messages.push(OpsMessage {
                    role: "user".into(),
                    text: text.clone(),
                    at: now.clone(),
                    status: None,
                });
            }
            st.messages.push(OpsMessage {
                role: "agent".into(),
                text: String::new(),
                at: now.clone(),
                status: Some("working".into()),
            });
        });
        let me = self.clone();
        let name = key.to_string();
        tokio::spawn(async move {
            let agent = me.mgr().config().helper_agent();
            let session = me.with_state(&name, |st| {
                if st.session_agent.unwrap_or(Agent::Bp) != agent {
                    st.session = None;
                    st.session_agent = None;
                }
                st.session.clone()
            });
            let mut out = me.run_agent(&prompt, session.as_deref()).await;
            if session.is_some() && out.lost_session {
                me.with_state(&name, |st| st.session = None);
                out = me.run_agent(&prompt, None).await;
            }
            me.with_state(&name, |st| {
                if let Some(s) = out.session.clone() {
                    st.session = Some(s);
                    st.session_agent = (agent != Agent::Bp).then_some(agent);
                }
                if let Some(m) = st.messages.iter_mut().rev().find(|m| m.role == "agent") {
                    m.status = Some(if out.ok { "done" } else { "failed" }.into());
                    m.text = match (out.ok, out.text.trim()) {
                        (false, _) if out.error.is_some() => out.error.unwrap(),
                        (_, t) if !t.is_empty() => t.to_string(),
                        (true, _) => "（做完了，没有说话）".into(),
                        (false, _) => "这一轮没做成，再说一次试试".into(),
                    };
                    m.at = crate::serve::server::now_iso();
                }
            });
            me.inner
                .agent_busy
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&name);
            if me.enabled() {
                me.after_agent(&name);
            }
        });
        Ok(())
    }

    async fn run_agent(&self, prompt: &str, session: Option<&str>) -> helper::Reply {
        let cfg = self.mgr().config();
        let agent = cfg.helper_agent();
        let cmd = agent.command(cfg, Job::Plan, &cfg.model, prompt, session);
        // Each plan owns its schedule files. Only the cross-plan assistant
        // can create/update other plans or start their agents.
        let mut mcp = self.inner.mcp.clone();
        mcp.tools = vec!["ops_get_plan", "ops_list_plans", "ops_accounts"];
        let tools = matches!(agent, Agent::Claude | Agent::Codex).then_some(&mcp);
        helper::run(agent, cmd, tools, RUN_LIMIT, |_| {}, |_| {}).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::ops::routes::tests::{plan_json, serve_with};
    use crate::serve::ops::PlanConfig;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    fn plan() -> PlanConfig {
        serde_json::from_value(plan_json()).unwrap()
    }

    fn topic() -> PlanConfig {
        serde_json::from_value(serde_json::json!({
            "name": "quanzhanshuo", "product": "全占说", "template": "p-20261109-1555", "voice": "xuezhang",
            "positioning": "一口气讲清楚：历史大事件、国际局势、真假之谜",
            "accounts": [
                {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
            "perDay": 4,
            "categories": ["历史大事件", "国际局势", "真假之谜", "热点背后", "人物与科技"],
            "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                      "weekend": ["10:30", "15:00", "20:00", "22:00"]}}))
        .unwrap()
    }

    #[test]
    fn only_quanzhanshuo_gets_its_editorial_rules_even_on_the_same_accounts() {
        let mut t = topic();
        t.short_slots.weekday = vec!["12:00".into()];
        t.categories = vec!["生活".into()];
        t.positioning = "厨房小技巧".into();
        let duty = Ask::DailyDuty {
            today: "2026-11-11".into(),
        };
        let original = agent_prompt(&t, &duty);
        t.name = "quanzhanshuo-extra".into();
        let other = agent_prompt(&t, &duty);
        for rule in [
            "夜航口播间",
            "柏林墙",
            "10–20 分钟",
            "场景冷开场",
            "表现好的长视频",
            "土木堡",
            "伊朗",
            "真假之谜",
        ] {
            assert!(original.contains(rule), "missing {rule}");
            assert!(!other.contains(rule), "inherited {rule}");
        }
        for want in [
            "厨房小技巧",
            "p-20261109-1555",
            "xuezhang",
            "工作日 12:00 发 1–3 分钟短视频",
            "titleWhy",
            "replies/2026-11-11.json",
        ] {
            assert!(other.contains(want), "missing {want}");
        }
    }

    #[test]
    fn the_planner_writes_cold_openings_without_a_contents_list() {
        let how = how_videos_are_made(&topic());
        assert!(how.contains("场景冷开场") && how.contains("目录"), "{how}");
    }

    #[test]
    fn a_plan_made_ahead_keeps_its_schedule_filled_instead_of_planning_tomorrow() {
        let mut p = topic();
        p.plan_ahead = 32;
        let prompt = agent_prompt(
            &p,
            &Ask::DailyDuty {
                today: "2026-11-29".into(),
            },
        );
        assert!(prompt.contains("排到 2026-12-31"), "{prompt}");
        assert!(prompt.contains("已经排好的不动"), "{prompt}");
        assert!(!prompt.contains("排明天"), "{prompt}");
    }

    #[test]
    fn topic_prompt_carries_positioning_rules_and_categories() {
        let p = agent_prompt(
            &topic(),
            &Ask::DailyDuty {
                today: "2026-11-11".into(),
            },
        );
        for want in [
            "一口气讲清楚：历史大事件、国际局势、真假之谜",
            "少于 4 条",
            "历史大事件、国际局势、真假之谜、热点背后、人物与科技",
            "明天（2026-11-12）",
            "categories.json",
            "抖音",
            "视频号",
            "6–16",
            "p-20261109-1555",
            "不要改 `lib/`",
            "仅自己可见",
            "中国观众",
            "知道一点",
            "夜航口播间（第 8 节",
        ] {
            assert!(p.contains(want), "missing {want}:\n{p}");
        }
        assert!(!p.contains("xhs-keywords"), "{p}");
    }

    #[test]
    fn the_daily_duty_answers_comments_where_the_topic_posts_to_douyin_or_channels() {
        let duty = Ask::DailyDuty {
            today: "2026-11-11".into(),
        };
        let p = agent_prompt(&topic(), &duty);
        for want in [
            "comments/2026-11-11.json",
            "replies/2026-11-11.json",
            "最多 20 条",
            "不争论政治",
            "口语",
            "客服腔",
        ] {
            assert!(p.contains(want), "missing {want}:\n{p}");
        }
        let mut t = topic();
        t.accounts.retain(|a| a.platform == "douyin");
        t.accounts[0].platform = "bilibili".into();
        assert!(!agent_prompt(&t, &duty).contains("replies/"));
    }

    #[test]
    fn a_topic_with_morning_shorts_is_told_which_slots_are_shorts() {
        let duty = Ask::DailyDuty {
            today: "2026-11-11".into(),
        };
        assert!(!agent_prompt(&topic(), &duty).contains("短视频"));
        let mut t = topic();
        t.per_day = 5;
        t.slots.weekday.insert(0, "08:00".into());
        t.slots.weekend.insert(0, "08:30".into());
        t.short_slots.weekday = vec!["08:00".into()];
        t.short_slots.weekend = vec!["08:30".into()];
        let p = agent_prompt(&t, &duty);
        for want in [
            "工作日 08:00、周末 08:30",
            "1–3 分钟短视频",
            "表现好的长视频",
        ] {
            assert!(p.contains(want), "missing {want}:\n{p}");
        }
    }

    #[test]
    fn a_topic_with_its_own_method_is_not_told_to_make_night_talks() {
        let mut t = topic();
        t.method = "儿童英语情景对话，1–3 分钟".into();
        let p = agent_prompt(
            &t,
            &Ask::DailyDuty {
                today: "2026-11-11".into(),
            },
        );
        assert!(p.contains("儿童英语情景对话，1–3 分钟"), "{p}");
        assert!(!p.contains("夜航口播间"), "{p}");
        assert!(!p.contains("柏林墙"), "{p}");
        assert!(!p.contains("10–20 分钟"), "{p}");
    }

    #[test]
    fn xiaohongshu_plan_keeps_keywords() {
        let p = agent_prompt(
            &plan(),
            &Ask::DailyDuty {
                today: "2026-11-11".into(),
            },
        );
        assert!(p.contains("xhs-keywords"));
    }

    /// A bp that answers 好的 (after `delay` seconds) and logs its argv.
    fn fake_bp(dir: &std::path::Path, delay: u32) -> String {
        let script = dir.join("agent-bp.sh");
        std::fs::write(&script, format!(r#"#!/bin/sh
printf '%s\n' "$@" >> "{d}/agent-argv.txt"; echo --- >> "{d}/agent-argv.txt"
sleep {delay}
printf '%s\n' '{{"type":"session_info","session_id":"S1"}}' '{{"type":"message_update","delta":{{"kind":"text","text":"排好了 7 条。"}}}}' '{{"type":"agent_end"}}'
"#, d = dir.display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    async fn settled(ops: &crate::serve::ops::Ops) {
        // Generous: under the full suite a fake bp can be slow to start.
        for _ in 0..300 {
            if !ops.agent_busy("bxs") {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("agent never finished");
    }

    #[test]
    fn a_topic_plan_is_not_told_about_product_code() {
        let mut p = plan();
        p.product_path = String::new();
        let text = agent_prompt(&p, &Ask::Talk("排下周".into()));
        assert!(!text.contains("产品代码"), "{text}");
        assert!(text.contains("出处"));
    }

    #[test]
    fn prompt_names_the_workbench_template_and_schedule_format() {
        let p = agent_prompt(&plan(), &Ask::Talk("排下周".into()));
        for needle in [
            "operations/bxs/journal.md",
            "schedule.json",
            "bxs-shorts",
            "/p/xhshub",
            "xhs-keywords.mjs",
            "全能薯薯",
            "排下周",
            "queries",
            "titleWhy",
        ] {
            assert!(p.contains(needle), "missing {needle}");
        }
        let d = agent_prompt(
            &plan(),
            &Ask::DailyDuty {
                today: "2026-11-01".into(),
            },
        );
        assert!(d.contains("metrics/2026-11-01.json") && d.contains("journal.md"));
    }

    #[tokio::test]
    async fn replies_are_kept_and_the_session_resumes() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with(fake_bp(tmp.path(), 0)).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        s.ops.say("bxs", Ask::Talk("排下周".into())).unwrap();
        settled(&s.ops).await;
        let st = s.ops.state("bxs");
        let texts: Vec<(&str, &str)> = st
            .messages
            .iter()
            .map(|m| (m.role.as_str(), m.text.as_str()))
            .collect();
        assert_eq!(texts, [("user", "排下周"), ("agent", "排好了 7 条。")]);
        assert_eq!(st.messages[1].status.as_deref(), Some("done"));
        assert_eq!(st.session.as_deref(), Some("S1"));
        s.ops.say("bxs", Ask::Talk("多讲迁移".into())).unwrap();
        settled(&s.ops).await;
        let argv = std::fs::read_to_string(tmp.path().join("agent-argv.txt")).unwrap();
        let second = argv.split("---\n").nth(1).unwrap();
        assert!(second.contains("--model\nm\n"), "{second}");
        assert!(second.contains("--resume\nS1"), "{second}");
    }

    #[tokio::test]
    async fn a_second_message_waits_for_the_first() {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with(fake_bp(tmp.path(), 2)).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        s.ops.say("bxs", Ask::Talk("排下周".into())).unwrap();
        assert!(s.ops.say("bxs", Ask::Talk("再说一句".into())).is_err());
        let r = s
            .post(
                "/api/ops/plans/bxs/messages",
                serde_json::json!({"text": "又一句"}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 409);
        settled(&s.ops).await;
    }

    #[tokio::test]
    async fn selected_cli_handles_chat_and_daily_topics_without_starting_bp() {
        use crate::serve::creation::runner::noop_notifier;
        use crate::serve::ops::routes::tests::{serve_config, topic_json};
        use std::fs;
        for agent in [Agent::Claude, Agent::Codex] {
            let tmp = tempfile::tempdir().unwrap();
            let cli = tmp.path().join(agent.name());
            fs::write(&cli, r#"#!/bin/sh
set -eu
printf '%s\n' "$@" >> calls; echo --- >> calls
test "$SHIZHEN_OPS_TOKEN" = t
if [ "$1" = exec ]; then
    printf '%s\n' '{"type":"thread.started","thread_id":"thread-1"}' '{"type":"item.completed","item":{"type":"agent_message","text":"已选题"}}' '{"type":"turn.completed"}'
else
    printf '%s\n' '{"type":"system","subtype":"init","session_id":"thread-1","mcp_servers":[{"name":"ops","status":"connected"}]}' '{"type":"result","result":"已选题"}'
fi
"#).unwrap();
            fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
            let s = serve_config(fake_bp(tmp.path(), 0), None, noop_notifier(), |c| {
                c.agent = Some(agent);
                let bin = Some(cli.display().to_string());
                match agent {
                    Agent::Claude => c.claude = bin,
                    _ => c.codex = bin,
                }
            })
            .await;
            assert_eq!(s.ops.assistant_json()["agent"], agent.name());
            let mut topic = topic_json();
            topic["name"] = "bxs".into();
            assert_eq!(
                s.post("/api/ops/plans", topic)
                    .send()
                    .await
                    .unwrap()
                    .status(),
                200
            );
            s.ops
                .with_state("bxs", |st| st.session = Some("legacy-bp-id".into()));
            let duty = || Ask::DailyDuty {
                today: "2026-12-15".into(),
            };
            s.ops.say("bxs", duty()).unwrap();
            settled(&s.ops).await;
            assert_eq!(s.ops.state("bxs").session_agent, Some(agent));
            s.ops.set_enabled(false);
            assert!(s.ops.say("bxs", duty()).is_err());
            assert!(s
                .ops
                .say(
                    "bxs",
                    Ask::Comments {
                        today: "2026-12-15".into()
                    }
                )
                .is_err());
            assert_eq!(
                s.post(
                    "/api/ops/plans/bxs/messages",
                    serde_json::json!({"text":"说说方向"})
                )
                .send()
                .await
                .unwrap()
                .status(),
                200
            );
            settled(&s.ops).await;
            let st = s.ops.state("bxs");
            assert!(!s.ops.enabled() && !s.ops.generating());
            for i in [0, 2] {
                assert_eq!(st.messages[i].text, "已选题");
                assert_eq!(st.messages[i].status.as_deref(), Some("done"));
            }
            let args = fs::read_to_string(s.ops.root().join("calls")).unwrap();
            assert!(
                args.contains("排明天") && args.contains("说说方向"),
                "{args}"
            );
            assert!(args.contains(&format!("{}/mcp/ops", s.base)));
            assert!(args.contains("SHIZHEN_OPS_TOKEN") && args.contains("ops_get_plan"));
            assert!(args.contains(if agent == Agent::Claude {
                "--mcp-config"
            } else {
                "mcp_servers.ops.required=true"
            }));
            assert!(!args.contains("legacy-bp-id"));
            assert_eq!(args.matches("thread-1").count(), 1);
            assert!(!tmp.path().join("agent-argv.txt").exists());
        }
    }

    #[tokio::test]
    async fn legacy_planning_keeps_bp_even_when_production_uses_agy() {
        use crate::serve::creation::runner::noop_notifier;
        use crate::serve::ops::routes::tests::serve_config;
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_config(fake_bp(tmp.path(), 0), None, noop_notifier(), |c| {
            c.model = "agy/legacy".into();
        })
        .await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        s.ops
            .with_state("bxs", |st| st.session = Some("old".into()));
        s.ops.say("bxs", Ask::Talk("继续".into())).unwrap();
        settled(&s.ops).await;
        let args = std::fs::read_to_string(tmp.path().join("agent-argv.txt")).unwrap();
        assert!(args.contains("--model\nagy/legacy\n--resume\nold"));
        s.ops.set_enabled(false);
        assert!(s.ops.chat(&plan(), "保持关闭".into()).is_err());
    }
}
