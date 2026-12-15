//! 运营: a plan (product + one Xiaohongshu account + template + direction)
//! whose own agent schedules a video a day. The plan's files live in the
//! video repo under `operations/<name>/`; what amux tracks about each day is
//! in `<config_dir>/ops/<name>.json`.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// One platform account a topic posts to.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TopicAccount {
    /// `douyin`, `channels`, `xiaohongshu`, `bilibili` or `youtube`.
    pub platform: String,
    pub account_id: String,
    pub nickname: String,
}

/// Posting times, `HH:MM` local, for weekdays and for weekends.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slots {
    #[serde(default)]
    pub weekday: Vec<String>,
    #[serde(default)]
    pub weekend: Vec<String>,
}

const PLATFORMS: [&str; 8] = [
    "douyin",
    "channels",
    "xiaohongshu",
    "bilibili",
    "youtube",
    "kuaishou",
    "toutiao",
    "weibo",
];

/// `operations/<name>/plan.toml`: what the user set; the agent reads it.
/// A plan is a topic: its positioning, one account per platform, how its
/// videos are made, how many a day and when they go out. Plans from before
/// topics (one Xiaohongshu account, one video at `post_at`) still read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanConfig {
    pub name: String,
    /// The topic's display name (the product, for older plans).
    pub product: String,
    /// The product's code on this Mac, where the agent reads its features;
    /// empty for a topic that is not one product.
    pub product_path: String,
    /// Older plans' one Xiaohongshu account; topics use `accounts`.
    pub account_id: String,
    pub nickname: String,
    /// `HH:MM`, local time: older plans' one daily post.
    pub post_at: String,
    /// A video project whose way of making videos each day follows.
    pub template: String,
    pub direction: String,
    pub accounts: Vec<TopicAccount>,
    pub positioning: String,
    pub voice: String,
    /// Videos a day; 0 in a file means "not set" (4 for topics, 1 for older plans).
    pub per_day: u32,
    pub slots: Slots,
    /// Slots whose video is a short (1–3 minutes, no length floor); each is
    /// also one of `slots`.
    pub short_slots: Slots,
    /// On: a finished video counts as confirmed and goes out at its time.
    pub auto_publish: bool,
    /// A category is judged only once it has this many posts.
    pub min_samples: u32,
    /// Videos a day kept for new or weak categories.
    pub explore: u32,
    pub categories: Vec<String>,
    /// `HH:MM`: when the agent plans tomorrow.
    pub plan_at: String,
    /// Below this much free disk no new video is started.
    pub disk_min_gb: u64,
    /// Shortest video, in minutes; 0 in a file means "not set" (10 for
    /// topics, no floor for older plans).
    pub min_minutes: u32,
    /// Optional production instructions, otherwise follow the topic's template.
    pub method: String,
    /// The model this topic's videos are made on (`provider/model`, one of
    /// `GET /api/creation/models`); empty means creation mode's default.
    pub model: String,
    /// Days of videos kept scheduled (and so made) ahead; 0 means the agent
    /// plans tomorrow each day.
    pub plan_ahead: u32,
    /// Videos made at once; the queue runs as many as the largest of the
    /// plans asks (0 or 1: one at a time).
    pub parallel: u32,
    /// On: the hot radar may add one hot item a day, on top of the slots.
    pub hot: bool,
}

impl Default for PlanConfig {
    fn default() -> Self {
        PlanConfig {
            name: String::new(),
            product: String::new(),
            product_path: String::new(),
            account_id: String::new(),
            nickname: String::new(),
            post_at: String::new(),
            template: String::new(),
            direction: String::new(),
            accounts: Vec::new(),
            positioning: String::new(),
            voice: String::new(),
            per_day: 0,
            slots: Slots::default(),
            short_slots: Slots::default(),
            auto_publish: false,
            min_samples: 4,
            explore: 1,
            categories: Vec::new(),
            plan_at: "18:00".into(),
            disk_min_gb: 30,
            min_minutes: 0,
            plan_ahead: 0,
            parallel: 0,
            method: String::new(),
            model: String::new(),
            hot: false,
        }
    }
}

pub fn plan_dir(root: &Path, name: &str) -> PathBuf {
    root.join("operations").join(name)
}

/// A plan name is a folder name and part of project names: `[a-z0-9-]`.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

impl PlanConfig {
    /// Only the original plan inherits its editorial rules. Display names
    /// and account nicknames can be shared by unrelated plans.
    fn is_quanzhanshuo(&self) -> bool {
        self.name == "quanzhanshuo"
    }

    fn uses_night_talk(&self) -> bool {
        self.is_quanzhanshuo() && self.method.is_empty()
    }

    /// Shared by the planner and the brief when no method was specified.
    fn template_instructions(&self) -> String {
        let mut text = if self.template.is_empty() {
            "按选题定位和本期 brief 确定画面风格和节奏。".to_string()
        } else {
            format!(
                "读 `{}` 项目的 brief，沿用它的画幅、版式和节奏，内容按本期 brief 调整。",
                self.template
            )
        };
        if !self.voice.is_empty() {
            text.push_str(&format!("音色用「{}」。", self.voice));
        } else if !self.template.is_empty() {
            text.push_str("音色沿用模板。");
        }
        text
    }

    /// The accounts it posts to; an older plan's one Xiaohongshu account.
    pub fn accounts(&self) -> Vec<TopicAccount> {
        if !self.accounts.is_empty() {
            return self.accounts.clone();
        }
        if self.account_id.is_empty() {
            return Vec::new();
        }
        let platform = self
            .account_id
            .split_once(':')
            .map(|(p, _)| p)
            .filter(|p| PLATFORMS.contains(p))
            .unwrap_or("xiaohongshu");
        vec![TopicAccount {
            platform: platform.into(),
            account_id: self.account_id.clone(),
            nickname: self.nickname.clone(),
        }]
    }

    /// Videos a day, with "not set" read as 4 for topics and 1 for older plans.
    pub fn videos_a_day(&self) -> u32 {
        match self.per_day {
            0 if self.accounts.is_empty() => 1,
            0 => 4,
            n => n,
        }
    }

    /// Shortest video in minutes, with "not set" read as 10 for topics and
    /// none for older plans.
    pub fn min_video_minutes(&self) -> u32 {
        match self.min_minutes {
            0 if self.accounts.is_empty() => 0,
            0 => 10,
            n => n,
        }
    }

    /// Its slots; an older plan's `post_at` every day.
    pub fn slots_or_post_at(&self) -> Slots {
        if !self.slots.weekday.is_empty() || !self.slots.weekend.is_empty() {
            return self.slots.clone();
        }
        Slots {
            weekday: vec![self.post_at.clone()],
            weekend: vec![self.post_at.clone()],
        }
    }

    /// Whether the video of `slot` (1-based) on `date` is a short: that
    /// slot's time is one of the day's `short_slots`.
    pub fn is_short(&self, date: &str, slot: u32) -> bool {
        let Ok(day) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
            return false;
        };
        let times = slots::slot_times(&self.slots_or_post_at(), day);
        let Some(at) = (slot as usize).checked_sub(1).and_then(|i| times.get(i)) else {
            return false;
        };
        slots::slot_times(&self.short_slots, day).contains(at)
    }

    /// Where the facts come from: the product's code, or for a topic plan,
    /// sources the agent cites.
    pub fn facts(&self) -> String {
        if self.product_path.is_empty() {
            "专题计划：讲的事实要有可靠出处（写进 brief），不要编".into()
        } else {
            format!(
                "产品代码：{}（功能、按钮、文案都以源码为准，不要编）",
                self.product_path
            )
        }
    }
}

pub fn check_plan(p: &PlanConfig) -> Result<(), String> {
    if !valid_name(&p.name) {
        return Err("计划名只能用小写字母、数字和 -".into());
    }
    let accounts = p.accounts();
    if accounts.is_empty() {
        return Err("要选至少一个账号".into());
    }
    for (i, a) in accounts.iter().enumerate() {
        if !PLATFORMS.contains(&a.platform.as_str()) || a.account_id.is_empty() {
            return Err(format!("账号「{}」不认识", a.nickname));
        }
        if accounts[..i].iter().any(|b| b.platform == a.platform) {
            return Err("每个平台只能选一个账号".into());
        }
    }
    let slots = p.slots_or_post_at();
    for at in slots.weekday.iter().chain(&slots.weekend) {
        post_minutes(at).ok_or("发布时间要写成 HH:MM")?;
    }
    for (shorts, list) in [
        (&p.short_slots.weekday, &slots.weekday),
        (&p.short_slots.weekend, &slots.weekend),
    ] {
        if let Some(at) = shorts.iter().find(|at| !list.contains(at)) {
            return Err(format!("短视频时段 {at} 不在发布时段里"));
        }
    }
    let most = slots.weekday.len().min(slots.weekend.len()) as u32;
    if p.per_day > most || p.videos_a_day() > most {
        return Err(format!("每天条数要在 1 到 {most} 之间（不能多于时段数）"));
    }
    post_minutes(&p.plan_at).ok_or("每天排期的时间要写成 HH:MM")?;
    Ok(())
}

/// `HH:MM` as minutes after midnight.
pub fn post_minutes(at: &str) -> Option<u32> {
    let (h, m) = at.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// Writes `plan.toml`, and the agent's files when they are not there yet.
pub fn save_plan(root: &Path, p: &PlanConfig) -> io::Result<()> {
    let dir = plan_dir(root, &p.name);
    if !is_ours(&p.name) {
        if dir.exists() {
            return Err(io::Error::other(format!(
                "{} 是薯薯那边的运营计划，换个名字",
                p.name
            )));
        }
        // Made here: from now on it is this app's.
        if let Some(path) = crate::config::config_path() {
            crate::config::add_ops_plan(&path, &p.name).map_err(io::Error::other)?;
        }
        if let Some(ours) = OURS.write().unwrap_or_else(|e| e.into_inner()).as_mut() {
            ours.push(p.name.clone());
        }
    }
    fs::create_dir_all(dir.join("metrics"))?;
    fs::create_dir_all(dir.join("reports"))?;
    let text = toml::to_string(p).map_err(io::Error::other)?;
    fs::write(dir.join("plan.toml"), text)?;
    for (file, empty) in [
        ("journal.md", "# 工作日志\n"),
        ("memory.md", "# 记忆\n\n讲过的功能、用过的角度和关键词。\n"),
        ("schedule.json", "[]\n"),
    ] {
        if !dir.join(file).exists() {
            fs::write(dir.join(file), empty)?;
        }
    }
    Ok(())
}

/// `[ops] plans`: the plans this app runs; `None` is every plan. The video
/// repo's `operations/` is shared with the hub, which runs the others, so to
/// this app they do not exist: not listed, not ticked, not the assistant's.
static OURS: std::sync::RwLock<Option<Vec<String>>> = std::sync::RwLock::new(None);

pub fn set_ours(names: Option<Vec<String>>) {
    *OURS.write().unwrap_or_else(|e| e.into_inner()) = names;
}

fn is_ours(name: &str) -> bool {
    visible(OURS.read().unwrap_or_else(|e| e.into_inner()).as_deref(), name)
}

fn visible(ours: Option<&[String]>, name: &str) -> bool {
    ours.is_none_or(|o| o.iter().any(|n| n == name))
}

pub fn load_plan(root: &Path, name: &str) -> Option<PlanConfig> {
    if !valid_name(name) || !is_ours(name) {
        return None;
    }
    let text = fs::read_to_string(plan_dir(root, name).join("plan.toml")).ok()?;
    let mut p: PlanConfig = toml::from_str(&text).ok()?;
    p.per_day = p.videos_a_day();
    Some(p)
}

/// Every plan in the video repo, by name.
pub fn plans(root: &Path) -> Vec<PlanConfig> {
    let mut names: Vec<String> = fs::read_dir(root.join("operations"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    names.sort();
    names.iter().filter_map(|n| load_plan(root, n)).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemStatus {
    /// In the schedule; no video yet.
    Planned,
    Generating,
    /// A video is ready for the user.
    Review,
    Confirmed,
    Posting,
    Posted,
    Failed,
    /// Not posted by the end of its day (older plans only).
    Skipped,
    /// A post that may or may not have gone out: never posted again by
    /// itself, never confirmed again.
    Unclear,
}

/// One search the note should be found by, with the agent's evidence.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub q: String,
    #[serde(default)]
    pub suggest_rank: Option<u32>,
    #[serde(default)]
    pub competition: String,
    #[serde(default)]
    pub in_title: bool,
    #[serde(default)]
    pub in_desc: bool,
    /// Where the note ranks for it, once posted and measured.
    #[serde(default)]
    pub our_rank: Option<u32>,
}

/// A video's title and text on one platform.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlatformCopy {
    pub title: String,
    pub desc: String,
}

/// How a video went out on one platform.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformPost {
    /// Local `YYYY-MM-DDTHH:MM`: when it goes out there.
    #[serde(default)]
    pub due: String,
    /// `Planned` until posted, then `Posting`, `Posted`, `Failed` or `Unclear`.
    pub status: ItemStatus,
    /// The account it went to (fixed once it is posted).
    #[serde(default)]
    pub account_id: String,
    #[serde(default)]
    pub nickname: String,
    #[serde(default)]
    pub publication: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// Times it was put back because 薯薯 could not be reached before any
    /// upload began (each 10 minutes later; after 2 it fails).
    #[serde(default)]
    pub retries: u32,
}

/// What made an item a hot one: when the radar found the news (the
/// deadline counts from here), where, and why it was picked.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HotInfo {
    /// Local `YYYY-MM-DDTHH:MM`.
    pub found_at: String,
    pub sources: Vec<String>,
    pub links: Vec<String>,
    pub why: String,
}

/// One event the radar judged, kept a few days so the same news is not
/// made twice.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HotRecord {
    pub key: String,
    pub title: String,
    /// Local `YYYY-MM-DDTHH:MM`.
    pub at: String,
    pub score: u32,
    /// `made` or `skipped`.
    pub decision: String,
    pub why: String,
}

/// One video of a topic: what the agent scheduled, its project, and how it
/// went out on each platform.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// `YYYY-MM-DD#n`, given when it is scheduled and kept when it moves.
    pub id: String,
    /// The day and slot (1-based) it was scheduled for.
    pub date: String,
    pub slot: u32,
    /// Local `YYYY-MM-DDTHH:MM`: when it goes out, now; moves when late.
    #[serde(default)]
    pub post_at: String,
    #[serde(default)]
    pub category: String,
    pub topic: String,
    #[serde(default)]
    pub title_why: String,
    #[serde(default)]
    pub brief: String,
    /// By platform.
    #[serde(default)]
    pub copy: BTreeMap<String, PlatformCopy>,
    #[serde(default)]
    pub queries: Vec<Query>,
    #[serde(default)]
    pub project: Option<String>,
    pub status: ItemStatus,
    #[serde(default)]
    pub confirmed_version: Option<String>,
    /// By platform.
    #[serde(default)]
    pub posts: BTreeMap<String, PlatformPost>,
    #[serde(default)]
    pub error: Option<String>,
    /// Being redone: the version it replaces. Until a newer one comes out
    /// that version is not "made" again (not after a restart either).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redo_from: Option<String>,
    /// Set on the radar's hot items, which live outside the slots.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot: Option<HotInfo>,
}

impl Item {
    pub fn planned(date: &str, slot: u32, topic: &str) -> Self {
        Item {
            id: format!("{date}#{slot}"),
            date: date.into(),
            slot,
            post_at: String::new(),
            category: String::new(),
            topic: topic.into(),
            title_why: String::new(),
            brief: String::new(),
            copy: BTreeMap::new(),
            queries: Vec::new(),
            project: None,
            status: ItemStatus::Planned,
            confirmed_version: None,
            posts: BTreeMap::new(),
            error: None,
            redo_from: None,
            hot: None,
        }
    }

    /// The day's `n`th hot item (`YYYY-MM-DD#hot`, then `#hot2`…): slot 0,
    /// going out when it was found so the queue takes it first.
    pub fn hot(date: &str, n: u32, topic: &str, info: HotInfo) -> Self {
        let mut it = Item::planned(date, 0, topic);
        it.id = if n <= 1 {
            format!("{date}#hot")
        } else {
            format!("{date}#hot{n}")
        };
        it.post_at = info.found_at.clone();
        it.hot = Some(info);
        it
    }

    pub fn is_hot(&self) -> bool {
        self.hot.is_some()
    }

    /// The confirmed version is only current until a newer one is made.
    fn status_with(&self, latest: impl FnOnce() -> Option<String>) -> ItemStatus {
        if self.status == ItemStatus::Confirmed && self.confirmed_version != latest() {
            return ItemStatus::Review;
        }
        self.status
    }

    /// The title to show: the first platform's.
    pub fn title(&self) -> &str {
        self.copy
            .values()
            .next()
            .map(|c| c.title.as_str())
            .unwrap_or("")
    }

    /// When it goes out, if set.
    pub fn post_time(&self) -> Option<chrono::NaiveDateTime> {
        chrono::NaiveDateTime::parse_from_str(&self.post_at, "%Y-%m-%dT%H:%M").ok()
    }
}

/// A day as plans before topics stored it; read once and turned into an item.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyDay {
    pub date: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub title_why: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub brief: String,
    #[serde(default)]
    pub queries: Vec<Query>,
    #[serde(default)]
    pub project: Option<String>,
    pub status: ItemStatus,
    #[serde(default)]
    pub confirmed_version: Option<String>,
    #[serde(default)]
    pub publication: Option<String>,
    #[serde(default)]
    pub note_url: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub nickname: Option<String>,
}

impl LegacyDay {
    /// The day as slot 1 of its date, its copy and post under the platform
    /// its account is on (Xiaohongshu for every older plan).
    pub fn into_item(self) -> Item {
        let platform = self
            .account_id
            .as_deref()
            .and_then(|a| a.split_once(':'))
            .map(|(p, _)| p.to_string())
            .unwrap_or_else(|| "xiaohongshu".into());
        let mut item = Item::planned(&self.date, 1, &self.topic);
        item.title_why = self.title_why;
        item.brief = self.brief;
        item.copy.insert(
            platform.clone(),
            PlatformCopy {
                title: self.title,
                desc: self.desc,
            },
        );
        item.queries = self.queries;
        item.project = self.project;
        item.status = self.status;
        item.confirmed_version = self.confirmed_version;
        item.error = self.error.clone();
        if self.publication.is_some() || self.account_id.is_some() {
            item.posts.insert(
                platform,
                PlatformPost {
                    due: String::new(),
                    status: match self.status {
                        ItemStatus::Posting
                        | ItemStatus::Posted
                        | ItemStatus::Failed
                        | ItemStatus::Unclear => self.status,
                        _ => ItemStatus::Planned,
                    },
                    account_id: self.account_id.unwrap_or_default(),
                    nickname: self.nickname.unwrap_or_default(),
                    publication: self.publication,
                    url: self.note_url,
                    error: self.error,
                    retries: 0,
                },
            );
        }
        item
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsMessage {
    /// `user` or `agent`.
    pub role: String,
    pub text: String,
    pub at: String,
    /// For the agent's: `working`, `done` or `failed`.
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpsState {
    /// The plan agent's bp conversation, resumed every time.
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub messages: Vec<OpsMessage>,
    /// By id (`YYYY-MM-DD#n`), so they list in order.
    #[serde(default)]
    pub items: BTreeMap<String, Item>,
    /// Older plans' days, read once into `items`.
    #[serde(default, skip_serializing)]
    pub days: BTreeMap<String, LegacyDay>,
    /// The last day the agent did its daily work, and metrics were fetched.
    #[serde(default)]
    pub last_duty: Option<String>,
    #[serde(default)]
    pub last_metrics: Option<String>,
    /// The last day the user was reminded that day's video is unconfirmed.
    #[serde(default)]
    pub reminded: Option<String>,
    /// `item id|platform` already told as looking limited.
    #[serde(default)]
    pub limited: std::collections::BTreeSet<String>,
    /// The last day the user was told the disk is too full to make videos.
    #[serde(default)]
    pub disk_warned: Option<String>,
    /// `platform|commentId` of every comment the account has answered.
    #[serde(default)]
    pub replied: std::collections::BTreeSet<String>,
    /// What the hot radar judged lately (a few days).
    #[serde(default)]
    pub hot_log: Vec<HotRecord>,
    /// The last day the user was told the hot lists cannot be read.
    #[serde(default)]
    pub hot_feeds_warned: Option<String>,
    /// The last day the user was told the judge cannot answer.
    #[serde(default)]
    pub hot_judge_warned: Option<String>,
    /// The day whose replies are being sent now (not kept across restarts).
    #[serde(skip)]
    pub replying: Option<String>,
}

impl OpsState {
    /// A platform taken off the plan: its posts that have not gone out
    /// (waiting or failed) are dropped, and an item whose other platforms
    /// all went out counts as posted. Returns how many posts were dropped.
    pub fn drop_platforms_not_in(&mut self, platforms: &[String]) -> usize {
        let mut dropped = 0;
        for d in self.items.values_mut() {
            let before = d.posts.len();
            d.posts.retain(|p, post| {
                platforms.contains(p)
                    || !matches!(post.status, ItemStatus::Planned | ItemStatus::Failed)
            });
            if d.posts.len() == before {
                continue;
            }
            dropped += before - d.posts.len();
            if d.status == ItemStatus::Failed
                && !d.posts.is_empty()
                && d.posts.values().all(|p| p.status == ItemStatus::Posted)
            {
                d.status = ItemStatus::Posted;
                d.error = None;
            }
        }
        dropped
    }
}

#[derive(Debug, Clone)]
pub struct StateStore {
    dir: PathBuf,
}

impl StateStore {
    pub fn new(dir: PathBuf) -> Self {
        StateStore { dir }
    }

    pub fn default_dir() -> Option<PathBuf> {
        crate::config::config_dir().map(|d| d.join("ops"))
    }

    pub fn load(&self, name: &str) -> OpsState {
        if !valid_name(name) {
            return OpsState::default();
        }
        let mut st: OpsState = fs::read_to_string(self.dir.join(format!("{name}.json")))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        for (_, day) in std::mem::take(&mut st.days) {
            let item = day.into_item();
            st.items.entry(item.id.clone()).or_insert(item);
        }
        st
    }

    /// Written whole and renamed into place.
    pub fn save(&self, name: &str, state: &OpsState) -> io::Result<()> {
        if !valid_name(name) {
            return Err(io::Error::other("bad plan name"));
        }
        fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(format!(".{name}.json.tmp"));
        fs::write(&tmp, serde_json::to_vec_pretty(state)?)?;
        fs::rename(tmp, self.dir.join(format!("{name}.json")))
    }
}

pub mod agent;
pub mod assistant;
pub mod board;
mod followers;
pub mod comments;
pub mod days;
pub mod hot;
pub mod metrics;
pub mod routes;
pub mod slots;
pub mod tools;

use crate::serve::creation::index;
use crate::serve::creation::runner::RunManager;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

/// Plans at runtime: their state, and what is running for them.
#[derive(Clone)]
pub struct Ops {
    pub(crate) inner: Arc<OpsInner>,
}

pub(crate) struct OpsInner {
    pub(crate) mgr: RunManager,
    store: StateStore,
    states: Mutex<HashMap<String, OpsState>>,
    metrics: Mutex<HashMap<(String, String), metrics::Snapshot>>,
    /// Plans whose agent is running.
    pub(crate) agent_busy: Mutex<HashSet<String>>,
    /// Whether the one video queue (for every plan) is running.
    pub(crate) generating: std::sync::atomic::AtomicBool,
    /// Whether the hot items' own worker is running.
    pub(crate) hot_generating: std::sync::atomic::AtomicBool,
    /// Items a queue worker has taken (`plan#id`), from picking it to the
    /// end of its checks: no other worker takes it or settles it meanwhile.
    pub(crate) making: Mutex<HashSet<String>>,
    /// Held while a tick runs, so ticks never overlap.
    pub(crate) ticking: tokio::sync::Mutex<()>,
    /// The last count of unanswered comments and when it was made.
    pub(crate) comment_counts: Mutex<Option<(std::time::Instant, serde_json::Value)>>,
    /// Whether comments are being counted.
    pub(crate) counting: std::sync::atomic::AtomicBool,
    /// The 运营 clock (`[ops] enabled`); off means no ticking, no agent, no posting.
    enabled: std::sync::atomic::AtomicBool,
    /// The 运营助手 talk.
    pub(crate) assistant: Mutex<assistant::Runtime>,
}

impl Ops {
    pub fn new(mgr: RunManager, store: StateStore) -> Self {
        Ops {
            inner: Arc::new(OpsInner {
                mgr,
                store,
                states: Mutex::new(HashMap::new()),
                metrics: Mutex::new(HashMap::new()),
                agent_busy: Mutex::new(HashSet::new()),
                generating: std::sync::atomic::AtomicBool::new(false),
                hot_generating: std::sync::atomic::AtomicBool::new(false),
                making: Mutex::new(HashSet::new()),
                ticking: tokio::sync::Mutex::new(()),
                comment_counts: Mutex::new(None),
                counting: std::sync::atomic::AtomicBool::new(false),
                enabled: std::sync::atomic::AtomicBool::new(true),
                assistant: Mutex::new(assistant::Runtime::default()),
            }),
        }
    }

    pub fn enabled(&self) -> bool {
        self.inner.enabled.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn set_enabled(&self, on: bool) {
        self.inner.enabled.store(on, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn root(&self) -> &Path {
        self.inner.mgr.root()
    }

    pub fn mgr(&self) -> &RunManager {
        &self.inner.mgr
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, OpsState>> {
        self.inner.states.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Change a plan's state under the lock, then save it.
    pub fn with_state<R>(&self, name: &str, f: impl FnOnce(&mut OpsState) -> R) -> R {
        let mut map = self.lock();
        let st = map
            .entry(name.to_string())
            .or_insert_with(|| self.inner.store.load(name));
        let out = f(st);
        if let Err(e) = self.inner.store.save(name, st) {
            eprintln!("ops: saving {name}: {e}");
        }
        out
    }

    /// Polling the inbox or opening the board must not rewrite stored history
    /// (including legacy days). Only mutations through with_state persist it.
    pub fn state(&self, name: &str) -> OpsState {
        self.lock()
            .entry(name.to_string())
            .or_insert_with(|| self.inner.store.load(name))
            .clone()
    }

    pub fn agent_busy(&self, name: &str) -> bool {
        self.inner
            .agent_busy
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(name)
    }

    /// A plan for the list: what it is, and its days at a glance.
    pub fn summary(&self, plan: &PlanConfig) -> Value {
        let st = self.state(&plan.name);
        // The inbox reads every slot, including years of posts. Scan the
        // project tiers once per plan, preserving find_project's precedence.
        let dirs = std::cell::OnceCell::new();
        let items: Vec<Value> = st
            .items
            .values()
            .map(|item| {
                let latest = item.project.as_ref().and_then(|name| {
                    let projects = dirs.get_or_init(|| {
                        let mut by_name = HashMap::new();
                        for p in index::list_projects(self.root()) {
                            by_name.entry(p.name).or_insert(p.dir);
                        }
                        by_name
                    });
                    index::latest_version_name(projects.get(name)?)
                });
                Self::item_with_version(item, latest)
            })
            .collect();
        json!({ "plan": plan, "items": items })
    }

    /// A plan for its board: items from yesterday on, the agent's latest
    /// direction, the numbers, posts that look limited, and the chat.
    pub fn detail(&self, plan: &PlanConfig) -> Value {
        let st = self.state(&plan.name);
        let since = (chrono::Local::now() - chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        // From yesterday on, by when it goes out now; and whatever is still
        // open, however old (an item moved again and again stays in sight).
        let items: Vec<Value> = st
            .items
            .values()
            .filter(|d| {
                d.date >= since
                    || d.post_at.get(..10).is_some_and(|p| p >= since.as_str())
                    || !matches!(d.status, ItemStatus::Posted | ItemStatus::Skipped)
            })
            .map(|d| self.item_json(d))
            .collect();
        let (stats, best) = board::stats(self, plan, chrono::Utc::now());
        let limits: Vec<Value> = st
            .limited
            .iter()
            .filter_map(|k| {
                let (id, platform) = k.split_once('|')?;
                let d = st.items.get(id)?;
                Some(json!({"itemId": id, "platform": platform, "title": d.title()}))
            })
            .collect();
        json!({
            "plan": plan,
            "items": items,
            "direction": board::direction(self.root(), plan),
            "stats": stats,
            "best": best,
            "limits": limits,
            "autoPublish": plan.auto_publish,
            "messages": st.messages,
            "agentBusy": self.agent_busy(&plan.name),
            "generating": self.generating(),
        })
    }

    /// An item as the phone and 薯薯 see it.
    pub fn item_json(&self, item: &Item) -> Value {
        Self::item_with_version(item, self.latest_version(item))
    }

    fn item_with_version(item: &Item, latest: Option<String>) -> Value {
        let mut v = serde_json::to_value(item).unwrap_or(Value::Null);
        v["status"] = json!(item.status_with(|| latest.clone()));
        v["title"] = json!(item.title());
        // The version a confirmation has to name.
        v["latestVersion"] = json!(latest);
        v
    }
}

/// How often amux runs the 运营 check itself (slots are not on the hour).
pub const TICK_EVERY: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Run the check every `every`, for as long as amux serves.
pub fn spawn_ticker(ops: Ops, every: std::time::Duration) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(every);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            ops.tick_if_free(chrono::Local::now()).await;
        }
    });
}

static OPS: OnceLock<Option<Ops>> = OnceLock::new();

/// Set up with creation mode's run manager; off when creation is.
pub(crate) fn init(mgr: Option<RunManager>, enabled: bool) -> Option<Ops> {
    OPS.get_or_init(|| {
        let ops = Ops::new(mgr?, StateStore::new(StateStore::default_dir()?));
        ops.set_enabled(enabled);
        Some(ops)
    })
    .clone()
}

pub(crate) fn get() -> Option<Ops> {
    OPS.get().cloned().flatten()
}

pub(crate) fn router() -> axum::Router<crate::serve::server::AppState> {
    routes::router_with(get())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_listed_plans_are_this_app_s() {
        let ours = vec!["quanzhanshuo".to_string()];
        assert!(visible(Some(&ours), "quanzhanshuo"));
        assert!(!visible(Some(&ours), "kandong"));
        assert!(visible(None, "kandong"));
    }

    fn plan(name: &str) -> PlanConfig {
        PlanConfig {
            name: name.into(),
            product: "搬小书".into(),
            product_path: "/p/xhshub".into(),
            account_id: "xiaohongshu:b".into(),
            nickname: "全能薯薯".into(),
            post_at: "20:00".into(),
            template: "bxs-shorts".into(),
            direction: "一天讲一个功能".into(),
            per_day: 1,
            ..PlanConfig::default()
        }
    }

    #[test]
    fn a_plan_without_hot_reads_as_off() {
        let p: PlanConfig = toml::from_str(r#"name = "x""#).unwrap();
        assert!(!p.hot);
    }

    #[test]
    fn a_hot_item_round_trips_and_sorts_first() {
        let info = HotInfo {
            found_at: "2026-12-07T13:40".into(),
            sources: vec!["toutiao".into(), "baidu".into()],
            links: vec![],
            why: "反差".into(),
        };
        let it = Item::hot("2026-12-07", 1, "华人厨师遇害", info.clone());
        assert_eq!(it.id, "2026-12-07#hot");
        assert_eq!(
            Item::hot("2026-12-07", 2, "t", info.clone()).id,
            "2026-12-07#hot2"
        );
        assert_eq!(it.slot, 0);
        assert_eq!(it.post_at, "2026-12-07T13:40");
        assert_eq!(it.status, ItemStatus::Planned);
        assert!(it.is_hot());
        let back: Item = serde_json::from_value(serde_json::to_value(&it).unwrap()).unwrap();
        assert_eq!(back.hot, Some(info));
        // Items from before keep reading as regular ones and write no extra field.
        let plain = Item::planned("2026-12-07", 1, "t");
        assert!(!plain.is_hot());
        assert!(serde_json::to_value(&plain).unwrap().get("hot").is_none());
    }

    fn write_toml(root: &std::path::Path, name: &str, text: &str) {
        let dir = root.join("operations").join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("plan.toml"), text).unwrap();
    }

    fn topic(name: &str) -> PlanConfig {
        PlanConfig {
            name: name.into(),
            product: "全占说".into(),
            template: "p-20261109-1555".into(),
            accounts: vec![
                TopicAccount {
                    platform: "douyin".into(),
                    account_id: "douyin:1".into(),
                    nickname: "全占说".into(),
                },
                TopicAccount {
                    platform: "channels".into(),
                    account_id: "channels:2".into(),
                    nickname: "全占说".into(),
                },
            ],
            positioning: "一口气讲清楚".into(),
            voice: "xuezhang".into(),
            per_day: 4,
            slots: Slots {
                weekday: vec![
                    "12:00".into(),
                    "17:30".into(),
                    "20:00".into(),
                    "21:45".into(),
                ],
                weekend: vec![
                    "10:30".into(),
                    "15:00".into(),
                    "20:00".into(),
                    "22:00".into(),
                ],
            },
            auto_publish: false,
            categories: vec![
                "历史大事件".into(),
                "国际局势".into(),
                "真假之谜".into(),
                "热点背后".into(),
                "人物与科技".into(),
            ],
            ..PlanConfig::default()
        }
    }

    #[test]
    fn a_topic_s_videos_are_at_least_ten_minutes_unless_set() {
        let mut p = PlanConfig {
            accounts: vec![TopicAccount {
                platform: "douyin".into(),
                account_id: "douyin:1".into(),
                nickname: String::new(),
            }],
            ..Default::default()
        };
        assert_eq!(p.min_video_minutes(), 10);
        p.min_minutes = 12;
        assert_eq!(p.min_video_minutes(), 12);
        assert_eq!(
            PlanConfig::default().min_video_minutes(),
            0,
            "older plans make short videos"
        );
    }

    #[test]
    fn old_plan_toml_reads_as_one_xiaohongshu_account() {
        let t = tempfile::tempdir().unwrap();
        write_toml(
            t.path(),
            "bxs",
            "name = \"bxs\"\nproduct = \"搬小书\"\naccountId = \"xiaohongshu:b\"\nnickname = \"全能薯薯\"\npostAt = \"20:00\"\ntemplate = \"bxs-shorts\"\ndirection = \"一天讲一个功能\"\n",
        );
        let p = load_plan(t.path(), "bxs").unwrap();
        let accounts = p.accounts();
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].platform, "xiaohongshu");
        assert_eq!(accounts[0].account_id, "xiaohongshu:b");
        assert_eq!(p.slots_or_post_at().weekday, vec!["20:00".to_string()]);
        assert_eq!(p.slots_or_post_at().weekend, vec!["20:00".to_string()]);
        assert_eq!(p.per_day, 1);
        assert_eq!(p.plan_at, "18:00");
        assert_eq!(p.min_samples, 4);
        assert_eq!(p.explore, 1);
        assert_eq!(p.disk_min_gb, 30);
        assert!(!p.auto_publish);
    }

    #[test]
    fn topic_toml_round_trips() {
        let t = tempfile::tempdir().unwrap();
        let p = topic("quanzhanshuo");
        check_plan(&p).unwrap();
        save_plan(t.path(), &p).unwrap();
        assert_eq!(load_plan(t.path(), "quanzhanshuo").unwrap(), p);
    }

    #[test]
    fn a_morning_short_slot_marks_that_slot_s_video_short() {
        let mut p = topic("q");
        p.per_day = 5;
        p.slots.weekday.insert(0, "08:00".into());
        p.slots.weekend.insert(0, "08:30".into());
        p.short_slots = Slots {
            weekday: vec!["08:00".into()],
            weekend: Vec::new(),
        };
        check_plan(&p).unwrap();
        // 2026-11-18 is a Wednesday, 2026-11-21 a Saturday
        assert!(p.is_short("2026-11-18", 1));
        assert!(!p.is_short("2026-11-18", 2));
        assert!(!p.is_short("2026-11-21", 1));
        assert!(!topic("q").is_short("2026-11-18", 1));
        p.short_slots.weekend = vec!["09:00".into()];
        assert!(check_plan(&p).unwrap_err().contains("短视频"));
    }

    #[test]
    fn a_platform_taken_off_the_plan_leaves_what_has_not_gone_out() {
        let post = |status| PlatformPost {
            due: String::new(),
            status,
            account_id: String::new(),
            nickname: String::new(),
            publication: None,
            url: None,
            error: None,
            retries: 0,
        };
        let mut st = OpsState::default();
        let mut waiting = Item::planned("2026-11-16", 1, "t");
        waiting.status = ItemStatus::Confirmed;
        for p in ["douyin", "channels", "xiaohongshu"] {
            waiting.posts.insert(p.into(), post(ItemStatus::Planned));
        }
        let mut half = Item::planned("2026-11-15", 2, "t");
        half.status = ItemStatus::Failed;
        half.error = Some("小红书失败".into());
        half.posts.insert("douyin".into(), post(ItemStatus::Posted));
        half.posts
            .insert("xiaohongshu".into(), post(ItemStatus::Failed));
        let mut gone = Item::planned("2026-11-14", 1, "t");
        gone.status = ItemStatus::Posted;
        gone.posts.insert("douyin".into(), post(ItemStatus::Posted));
        gone.posts
            .insert("xiaohongshu".into(), post(ItemStatus::Posted));
        for d in [waiting, half, gone] {
            st.items.insert(d.id.clone(), d);
        }
        let n = st.drop_platforms_not_in(&["douyin".to_string(), "channels".to_string()]);
        assert_eq!(n, 2);
        let keys = |id: &str| st.items[id].posts.keys().cloned().collect::<Vec<_>>();
        assert_eq!(keys("2026-11-16#1"), ["channels", "douyin"]);
        assert_eq!(st.items["2026-11-16#1"].status, ItemStatus::Confirmed);
        // what failed only on the dropped platform has gone out everywhere left
        assert_eq!(keys("2026-11-15#2"), ["douyin"]);
        assert_eq!(st.items["2026-11-15#2"].status, ItemStatus::Posted);
        assert_eq!(st.items["2026-11-15#2"].error, None);
        // posted stays on record
        assert_eq!(keys("2026-11-14#1"), ["douyin", "xiaohongshu"]);
    }

    #[test]
    fn a_topic_without_per_day_makes_four() {
        let t = tempfile::tempdir().unwrap();
        write_toml(
            t.path(),
            "q",
            "name = \"q\"\nproduct = \"全占说\"\ntemplate = \"x\"\n[[accounts]]\nplatform = \"douyin\"\naccountId = \"douyin:1\"\nnickname = \"全占说\"\n",
        );
        assert_eq!(load_plan(t.path(), "q").unwrap().per_day, 4);
    }

    #[test]
    fn check_plan_rejects_bad_topics() {
        let mut p = topic("q");
        p.accounts[1].platform = "douyin".into();
        assert!(check_plan(&p).is_err(), "two douyin accounts");
        let mut p = topic("q");
        p.slots.weekday[0] = "9:00".into();
        assert!(check_plan(&p).is_err(), "bad slot");
        let mut p = topic("q");
        p.per_day = 0;
        p.slots.weekend.truncate(2);
        assert!(
            check_plan(&p).is_err(),
            "unset means 4, more than 2 weekend slots"
        );
        let mut p = topic("q");
        p.per_day = 5;
        assert!(check_plan(&p).is_err(), "more than slots");
        let mut p = topic("q");
        p.plan_at = "18".into();
        assert!(check_plan(&p).is_err(), "bad plan_at");
    }

    #[test]
    fn plans_round_trip_and_get_their_files() {
        let t = tempfile::tempdir().unwrap();
        save_plan(t.path(), &plan("bxs")).unwrap();
        let dir = t.path().join("operations/bxs");
        for f in ["plan.toml", "journal.md", "memory.md", "schedule.json"] {
            assert!(dir.join(f).exists(), "{f}");
        }
        assert_eq!(
            std::fs::read_to_string(dir.join("schedule.json"))
                .unwrap()
                .trim(),
            "[]"
        );
        // A second save keeps what the agent wrote.
        std::fs::write(dir.join("journal.md"), "日志").unwrap();
        let mut p = plan("bxs");
        p.post_at = "21:30".into();
        save_plan(t.path(), &p).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("journal.md")).unwrap(),
            "日志"
        );
        assert_eq!(plans(t.path()), vec![p]);
    }

    #[test]
    fn plans_skip_folders_without_a_plan() {
        let t = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(t.path().join("operations/stray")).unwrap();
        save_plan(t.path(), &plan("bxs")).unwrap();
        assert_eq!(plans(t.path()).len(), 1);
    }

    #[test]
    fn plan_names_and_times_are_checked() {
        assert!(check_plan(&plan("bxs-daily")).is_ok());
        assert!(check_plan(&plan("搬小书")).is_err());
        assert!(check_plan(&plan("../x")).is_err());
        let mut p = plan("bxs");
        p.post_at = "25:00".into();
        assert!(check_plan(&p).is_err());
        p.post_at = "8:05".into();
        assert!(check_plan(&p).is_err(), "HH:MM only");
    }

    #[test]
    fn state_round_trips_and_lists_items_by_id() {
        let t = tempfile::tempdir().unwrap();
        let store = StateStore::new(t.path().to_path_buf());
        assert_eq!(store.load("bxs"), OpsState::default());
        let mut s = OpsState::default();
        for it in [
            Item::planned("2026-11-03", 1, "b"),
            Item::planned("2026-11-02", 2, "a2"),
            Item::planned("2026-11-02", 1, "a1"),
        ] {
            s.items.insert(it.id.clone(), it);
        }
        store.save("bxs", &s).unwrap();
        let loaded = store.load("bxs");
        assert_eq!(loaded, s);
        let ids: Vec<&str> = loaded.items.keys().map(|k| k.as_str()).collect();
        assert_eq!(ids, ["2026-11-02#1", "2026-11-02#2", "2026-11-03#1"]);
        assert_eq!(serde_json::to_value(ItemStatus::Review).unwrap(), "review");
    }

    #[test]
    fn old_state_with_days_reads_as_items() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(
            t.path().join("bxs.json"),
            r#"{"days":{"2026-11-11":{"date":"2026-11-11","topic":"导出","title":"标题","desc":"正文","status":"posted","publication":"p1","noteUrl":"u","accountId":"xiaohongshu:b","nickname":"全能薯薯"}}}"#,
        )
        .unwrap();
        let st = StateStore::new(t.path().to_path_buf()).load("bxs");
        assert!(st.days.is_empty());
        let it = &st.items["2026-11-11#1"];
        assert_eq!(
            (it.slot, it.status, it.title()),
            (1, ItemStatus::Posted, "标题")
        );
        let post = &it.posts["xiaohongshu"];
        assert_eq!(post.publication.as_deref(), Some("p1"));
        assert_eq!(post.status, ItemStatus::Posted);
        assert_eq!(post.account_id, "xiaohongshu:b");
    }
}
