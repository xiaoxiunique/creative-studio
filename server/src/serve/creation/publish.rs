//! Sending a result to Xiaohongshu, 视频号, 抖音, 哔哩哔哩 or YouTube: what the agent is told when drafting
//! and when posting, what amux reads back out of its answer, and which cover
//! goes.

use super::agent::{Agent, Job};
use super::helper::{self, Mcp};
use super::index::{self, ProjectRef};
use super::model::{PubEntry, PubStatus, Publication};
use super::runner::{new_id, CreationError, RunManager};
use super::shushu::{Shushu, ShushuError};
use serde_json::json;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

const DRAFT: &str = "@@draft ";
const PUBLISHED: &str = "@@published ";
const FAILED: &str = "@@failed ";

/// Posts go out public on every platform (the user's call, 2026-11-05: 小红书,
/// 抖音 and 哔哩哔哩 no longer default to 仅自己可见; 视频号 has no private).
/// A publication's own `public` now only marks a 运营 post.
pub const POST_PUBLIC: bool = true;

pub const TITLE_MAX: usize = 20;
/// A 视频号 short title.
pub const SHORT_TITLE: std::ops::RangeInclusive<usize> = 6..=16;
/// A 抖音 video's title.
pub const DOUYIN_TITLE_MAX: usize = 30;
/// A 哔哩哔哩 video's title, 简介 and tags, as shushu checks them.
pub const BILIBILI_TITLE_MAX: usize = 80;
pub const BILIBILI_DESC_MAX: usize = 2000;
pub const BILIBILI_TAGS: std::ops::RangeInclusive<usize> = 1..=10;
pub const BILIBILI_TAG_MAX: usize = 20;
/// 分区 生活 · 日常, shushu's own default.
pub const BILIBILI_TID: u32 = 21;
/// A YouTube video's title and description, and its tags all together
/// (counted YouTube's way: see `youtube_tags_len`), as shushu checks them.
pub const YOUTUBE_TITLE_MAX: usize = 100;
pub const YOUTUBE_DESC_MAX: usize = 5000;
pub const YOUTUBE_TAGS_TOTAL_MAX: usize = 500;
pub const DESC_MAX: usize = 1000;
/// 快手 has one caption: the title on its first line, then the description.
pub const KUAISHOU_CAPTION_MAX: usize = 500;
/// 今日头条's video form has only a title (西瓜视频's upload page).
pub const TOUTIAO_TITLE_MAX: usize = 30;
/// A 微博 is one text: the title on its first line, then the description.
pub const WEIBO_TEXT_MAX: usize = 2000;
/// The short first line of a 快手 caption or a 微博.
pub const FIRST_LINE_MAX: usize = 30;
/// Each of the version's docs, as far as the draft needs to see it.
const DOC_MAX: usize = 8000;

/// The platform an account is on, from shushu's `<platform>:<uid>` ids.
pub fn platform_of(account_id: &str) -> &'static str {
    if account_id.starts_with("channels:") {
        "channels"
    } else if account_id.starts_with("douyin:") {
        "douyin"
    } else if account_id.starts_with("bilibili:") {
        "bilibili"
    } else if account_id.starts_with("youtube:") {
        "youtube"
    } else if account_id.starts_with("kuaishou:") {
        "kuaishou"
    } else if account_id.starts_with("toutiao:") {
        "toutiao"
    } else if account_id.starts_with("weibo:") {
        "weibo"
    } else {
        "xiaohongshu"
    }
}

/// What the user calls the platform.
pub fn label(platform: &str) -> &'static str {
    match platform {
        "channels" => "视频号",
        "douyin" => "抖音",
        "bilibili" => "哔哩哔哩",
        "youtube" => "YouTube",
        "kuaishou" => "快手",
        "toutiao" => "今日头条",
        "weibo" => "微博",
        _ => "小红书",
    }
}

/// The one text 快手 and 微博 take: the title, then the description.
pub fn post_text(title: &str, desc: &str) -> String {
    let (title, desc) = (title.trim(), desc.trim());
    if desc.is_empty() {
        title.to_string()
    } else {
        format!("{title}\n{desc}")
    }
}

/// 哔哩哔哩 and YouTube take a landscape (16:9) video; 小红书, 抖音 and
/// 视频号 a portrait (3:4) one.
pub fn wants_landscape(platform: &str) -> bool {
    matches!(platform, "bilibili" | "youtube")
}

fn shape_name(platform: &str) -> &'static str {
    if wants_landscape(platform) {
        "横版（16:9）"
    } else {
        "竖版（3:4）"
    }
}

/// The draft run has no tools, so everything it may read is in here.
pub fn draft_prompt(platform: &str, title: &str, brief: &str, docs: &[(String, String)]) -> String {
    let docs: String = docs
        .iter()
        .map(|(path, text)| {
            let text: String = text.chars().take(DOC_MAX).collect();
            format!("\n\n### {path}\n\n{text}")
        })
        .collect();
    let (ask, rules, fields) = match platform {
        "channels" => (
            "帮这条视频写视频号的短标题和描述",
            format!(
                "- 短标题 {}–{} 个字，说清这条讲什么，不放话题。\n\
                 - 描述要短：一两句点出看点，结尾 1–2 个话题，写成 `#话题` 文字。\n",
                SHORT_TITLE.start(),
                SHORT_TITLE.end()
            ),
            "{\"title\":\"短标题\",\"desc\":\"描述\"}",
        ),
        "douyin" => (
            "帮这条视频写抖音的标题和简介",
            format!(
                "- 标题不超过 {DOUYIN_TITLE_MAX} 个字，说清这条讲什么，不放话题。\n\
                 - 简介要短：一两句点出看点，结尾 2–4 个话题，写成 `#话题` 文字。\n"
            ),
            "{\"title\":\"标题\",\"desc\":\"简介\"}",
        ),
        // Tags are a field of their own on 哔哩哔哩, not `#话题` in the text.
        "bilibili" => (
            "帮这条视频写 B 站的标题、简介和标签",
            format!(
                "- 标题不超过 {BILIBILI_TITLE_MAX} 个字，但尽量短，20 字左右说清这条讲什么，不放话题。\n\
                 - 简介写两三行：讲了什么、看点在哪；不放 `#话题`。\n\
                 - 标签 3–8 个，每个不超过 {BILIBILI_TAG_MAX} 个字，不带 #，单独放在 tags 里。\n"
            ),
            "{\"title\":\"标题\",\"desc\":\"简介\",\"tags\":[\"标签\",\"标签\"]}",
        ),
        // Like 哔哩哔哩, tags are a field of their own; `#hashtags` at the end
        // of the description are YouTube's own (up to 3 show above the title).
        "youtube" => (
            "帮这条视频写 YouTube 的标题、说明和标签",
            format!(
                "- 用视频内容本身的语言写（视频是中文就写中文，是英文就写英文）。\n\
                 - 标题不超过 {YOUTUBE_TITLE_MAX} 个字符，但尽量短、让人想点，说清这条讲什么；不能有 < 或 >。\n\
                 - 说明写几段短的：讲了什么、看点在哪；最后可以单独一行放 1–3 个 `#hashtag`。不能有 < 或 >。\n\
                 - 标签 5–15 个，不带 #、不含逗号，单独放在 tags 里；全部标签合计不超过 {YOUTUBE_TAGS_TOTAL_MAX} 个字符（每个标签的字数，带空格的再加 2，标签之间各加 1）。\n"
            ),
            "{\"title\":\"标题\",\"desc\":\"说明\",\"tags\":[\"标签\",\"标签\"]}",
        ),
        "kuaishou" => (
            "帮这条视频写快手的作品描述",
            format!(
                "- title 是描述的第一行：不超过 {FIRST_LINE_MAX} 个字，说清这条讲什么，不放话题。\n\
                 - desc 接在后面：一两句点出看点，结尾 2–4 个话题，写成 `#话题` 文字。\n\
                 - 两段合起来不超过 {KUAISHOU_CAPTION_MAX} 个字。\n"
            ),
            "{\"title\":\"第一行\",\"desc\":\"后面的描述\"}",
        ),
        // 西瓜视频's upload page takes a title only; the desc is kept but not sent.
        "toutiao" => (
            "帮这条视频写今日头条视频的标题",
            format!(
                "- 标题不超过 {TOUTIAO_TITLE_MAX} 个字，有信息量、说清这条讲什么，别标题党，不放话题。\n\
                 - desc 写一句话概括这条视频（不会发出去，只给人看）。\n"
            ),
            "{\"title\":\"标题\",\"desc\":\"一句话\"}",
        ),
        // 微博's topics are `#话题#`, closed on both sides.
        "weibo" => (
            "帮这条视频写一条微博",
            format!(
                "- title 是微博的第一行：不超过 {FIRST_LINE_MAX} 个字，说清这条讲什么。\n\
                 - desc 接在后面：两三句点出看点，结尾 1–3 个微博话题，写成 `#话题#`（前后都有 #）。\n\
                 - 两段合起来不超过 {WEIBO_TEXT_MAX} 个字。\n"
            ),
            "{\"title\":\"第一行\",\"desc\":\"后面的正文\"}",
        ),
        _ => (
            "帮这条视频写小红书笔记的标题和正文",
            format!(
                "- 标题不超过 {TITLE_MAX} 个字，抓眼球但别标题党，不放话题。\n\
                 - 正文口语、分短段，讲清观众能得到什么；结尾放 3–5 个话题，写成 `#话题` 文字。\n"
            ),
            "{\"title\":\"…\",\"desc\":\"…\"}",
        ),
    };
    format!(
        "[App 要把视频发到{}] 项目「{title}」。下面是它的 brief 和这一版的文案，{ask}。\n\n\
         要求：\n{rules}\
         - 不要编视频里没有的内容。\n\n\
         只输出一行，不要别的文字：\n\
         @@draft {fields}\n\
         （JSON 一行写完，正文里的换行写成 \\n。）\n\n\
         ## brief\n\n{brief}{docs}",
        label(platform)
    )
}

fn publish_tool(platform: &str) -> &'static str {
    match platform {
        "channels" => "channels_publish",
        "douyin" => "douyin_publish",
        "bilibili" => "bilibili_publish",
        "youtube" => "youtube_publish",
        "kuaishou" => "kuaishou_publish",
        "toutiao" => "toutiao_publish_video",
        "weibo" => "weibo_publish_video",
        _ => "xhs_publish_note",
    }
}

/// Everything about the post is fixed here; the agent only carries it out.
/// The exact MCP tool and arguments for a post. 运营 calls this directly; the
/// chat path turns the same call into a prompt for the agent.
fn publish_request(
    platform: &str,
    account_id: &str,
    title: &str,
    desc: &str,
    tags: &[String],
    video: &Path,
    cover: Option<&Path>,
    public: bool,
) -> (&'static str, serde_json::Value, &'static str) {
    let tool = publish_tool(platform);
    match platform {
        // 视频号's web page has no 仅自己可见: it always goes out public.
        "channels" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "desc": desc,
                "shortTitle": title,
            }),
            "视频",
        ),
        // The cover is merged into the video's first frame, which 抖音 uses.
        "douyin" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "title": title,
                "desc": desc,
                "visibility": if public { "public" } else { "private" },
            }),
            "视频",
        ),
        // Like 抖音, the cover is the video's first frame.
        "bilibili" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "title": title,
                "desc": desc,
                "tags": tags,
                "tid": BILIBILI_TID,
                "visibility": if public { "public" } else { "private" },
            }),
            "视频",
        ),
        // `cover` is the 16:9 thumbnail; without one YouTube picks a frame.
        "youtube" => {
            let mut args = json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "title": title,
                "desc": desc,
                "tags": tags,
                "visibility": if public { "public" } else { "private" },
            });
            if let Some(c) = cover {
                args["cover"] = json!(c.display().to_string());
            }
            (tool, args, "视频")
        }
        // The cover is merged into the video's first frame, as for 抖音.
        "kuaishou" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "caption": post_text(title, desc),
                "visibility": if public { "public" } else { "private" },
            }),
            "视频",
        ),
        // No 仅自己可见 on 今日头条's video page: posts always go out public.
        "toutiao" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "title": title,
            }),
            "视频",
        ),
        "weibo" => (
            tool,
            json!({
                "accountId": account_id,
                "video": video.display().to_string(),
                "text": post_text(title, desc),
                "visibility": if public { "public" } else { "private" },
            }),
            "视频",
        ),
        _ => {
            let mut args = json!({
                "accountId": account_id,
                "title": title,
                "desc": desc,
                "video": video.display().to_string(),
                "private": !public,
            });
            if let Some(c) = cover {
                args["cover"] = json!(c.display().to_string());
            }
            (tool, args, "笔记")
        }
    }
}

/// Everything about the post is fixed here; the agent only carries it out.
pub fn publish_prompt(
    platform: &str,
    account_id: &str,
    title: &str,
    desc: &str,
    tags: &[String],
    video: &Path,
    cover: Option<&Path>,
    public: bool,
) -> String {
    let (tool, args, what) = publish_request(
        platform, account_id, title, desc, tags, video, cover, public,
    );
    let args = serde_json::to_string_pretty(&args).expect("json");
    format!(
        "[App 确认发布到{}] 用户已经在手机上确认了下面这条{what}，请发出去。\n\n\
         1. 用 mcp 工具加载 shushu。\n\
         2. 只调用一次 shushu 的 {tool}，参数就是下面这个 JSON，原样照用，一个字段都不要改、不要加，也不要先 dryRun：\n\n\
         ```json\n{args}\n```\n\n\
         3. 不要调用任何别的写操作（改可见性、删除等），不要改动仓库里的文件。\n\n\
         结果只用一行告诉 App：\n\
         - 成功：@@published <返回的 id>\n\
         - 失败：@@failed <一句话原因>\n\
         没有拿到明确结果（比如超时）时照实说，不要重试发布。",
        label(platform)
    )
}

#[derive(Debug, Default, PartialEq)]
pub struct Markers {
    /// Title, desc and (哔哩哔哩 and YouTube only) tags.
    pub draft: Option<(String, String, Vec<String>)>,
    pub published: Option<String>,
    pub failed: Option<String>,
}

/// The `@@` lines of a draft or publish answer.
pub fn markers(text: &str) -> Markers {
    let mut m = Markers::default();
    for line in text.lines().map(str::trim) {
        if let Some(j) = line.strip_prefix(DRAFT) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(j) {
                if let (Some(t), Some(d)) = (v["title"].as_str(), v["desc"].as_str()) {
                    let tags: Vec<String> = v["tags"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|t| t.as_str().map(str::to_string))
                        .collect();
                    m.draft = Some((t.to_string(), d.to_string(), tidy_tags(&tags)));
                }
            }
        } else if let Some(id) = line.strip_prefix(PUBLISHED) {
            m.published = Some(id.trim().to_string()).filter(|s| !s.is_empty());
        } else if let Some(why) = line.strip_prefix(FAILED) {
            m.failed = Some(why.trim().to_string());
        }
    }
    m
}

/// Tags as 哔哩哔哩 takes them: trimmed, without `#`, no blanks or repeats.
pub fn tidy_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in tags {
        let t = t.trim().trim_matches('#').trim().to_string();
        if !t.is_empty() && !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

/// The `#话题` in a text, in order, without repeats.
pub fn hashtags(text: &str) -> Vec<String> {
    let tags: Vec<String> = text
        .split_whitespace()
        .flat_map(|w| w.split('#').skip(1))
        .map(String::from)
        .collect();
    tidy_tags(&tags)
}

/// Tags for a post 运营 sends without asking bp to draft: 哔哩哔哩 needs
/// 1–10 and YouTube takes some, both from the text's `#话题`; elsewhere the
/// `#话题` stay in the text.
pub fn planned_tags(platform: &str, desc: &str) -> Result<Vec<String>, String> {
    match platform {
        "bilibili" => {
            let tags: Vec<String> = hashtags(desc)
                .into_iter()
                .filter(|t| t.chars().count() <= BILIBILI_TAG_MAX)
                .take(*BILIBILI_TAGS.end())
                .collect();
            check_tags(&tags).map_err(|e| format!("哔哩哔哩的标签取自简介里的 #话题：{e}"))?;
            Ok(tags)
        }
        "youtube" => {
            let mut tags = hashtags(desc);
            while check_youtube_tags(&tags).is_err() && !tags.is_empty() {
                tags.pop();
            }
            Ok(tags)
        }
        _ => Ok(Vec::new()),
    }
}

/// How long YouTube counts tags to be: each tag's characters, two more for
/// a tag with a space (it gets quoted), and a comma between tags.
pub fn youtube_tags_len(tags: &[String]) -> usize {
    let each: usize = tags
        .iter()
        .map(|t| t.chars().count() + 2 * usize::from(t.chars().any(char::is_whitespace)))
        .sum();
    each + tags.len().saturating_sub(1)
}

/// What YouTube takes as tags (already tidied): none at all is fine.
pub fn check_youtube_tags(tags: &[String]) -> Result<(), String> {
    if let Some(t) = tags.iter().find(|t| t.contains([',', '，', '<', '>'])) {
        return Err(format!("标签「{t}」不行：不能有逗号、< 或 >"));
    }
    let n = youtube_tags_len(tags);
    if n > YOUTUBE_TAGS_TOTAL_MAX {
        return Err(format!(
            "标签合计 {n} 个字，最多 {YOUTUBE_TAGS_TOTAL_MAX}（含逗号）"
        ));
    }
    Ok(())
}

/// What 哔哩哔哩 takes as tags (already tidied).
pub fn check_tags(tags: &[String]) -> Result<(), String> {
    if !BILIBILI_TAGS.contains(&tags.len()) {
        return Err(format!(
            "标签要 {}–{} 个",
            BILIBILI_TAGS.start(),
            BILIBILI_TAGS.end()
        ));
    }
    if let Some(t) = tags
        .iter()
        .find(|t| t.chars().count() > BILIBILI_TAG_MAX || t.contains([',', '，']))
    {
        return Err(format!(
            "标签「{t}」不行：每个最多 {BILIBILI_TAG_MAX} 个字，不能有逗号"
        ));
    }
    Ok(())
}

/// What Xiaohongshu takes.
#[cfg(test)]
pub fn check_draft(title: &str, desc: &str) -> Result<(), String> {
    check_draft_for("xiaohongshu", title, desc)
}

/// What the platform takes.
pub fn check_draft_for(platform: &str, title: &str, desc: &str) -> Result<(), String> {
    let n = title.trim().chars().count();
    if platform == "channels" {
        if !SHORT_TITLE.contains(&n) {
            return Err(format!(
                "短标题要 {}–{} 个字",
                SHORT_TITLE.start(),
                SHORT_TITLE.end()
            ));
        }
    } else if platform == "douyin" {
        if n == 0 || n > DOUYIN_TITLE_MAX {
            return Err(format!("标题要 1–{DOUYIN_TITLE_MAX} 个字"));
        }
    } else if platform == "bilibili" {
        if n == 0 || n > BILIBILI_TITLE_MAX {
            return Err(format!("标题要 1–{BILIBILI_TITLE_MAX} 个字"));
        }
    } else if platform == "kuaishou" || platform == "weibo" {
        if n == 0 || n > FIRST_LINE_MAX {
            return Err(format!("第一行要 1–{FIRST_LINE_MAX} 个字"));
        }
        let (max, what) = if platform == "kuaishou" {
            (KUAISHOU_CAPTION_MAX, "作品描述")
        } else {
            (WEIBO_TEXT_MAX, "微博")
        };
        if post_text(title, desc).chars().count() > max {
            return Err(format!("{what}太长了（最多 {max} 字）"));
        }
        return Ok(());
    } else if platform == "toutiao" {
        if n == 0 || n > TOUTIAO_TITLE_MAX {
            return Err(format!("标题要 1–{TOUTIAO_TITLE_MAX} 个字"));
        }
    } else if platform == "youtube" {
        if n == 0 || n > YOUTUBE_TITLE_MAX {
            return Err(format!("标题要 1–{YOUTUBE_TITLE_MAX} 个字"));
        }
        if title.contains(['<', '>']) || desc.contains(['<', '>']) {
            return Err("标题和说明里不能有 < 或 >".into());
        }
    } else if n == 0 || n > TITLE_MAX {
        return Err(format!("标题要 1–{TITLE_MAX} 个字"));
    }
    let desc_max = match platform {
        "bilibili" => BILIBILI_DESC_MAX,
        "youtube" => YOUTUBE_DESC_MAX,
        _ => DESC_MAX,
    };
    if desc.chars().count() > desc_max {
        return Err(format!("正文太长了（最多 {desc_max} 字）"));
    }
    Ok(())
}

/// 视频号, 抖音, 哔哩哔哩, 快手, 今日头条 and 微博 use a frame of the video as the cover, so
/// the cover is merged in front of the video before it goes.
fn takes_cover_frame(platform: &str) -> bool {
    matches!(
        platform,
        "channels" | "douyin" | "bilibili" | "kuaishou" | "toutiao" | "weibo"
    )
}

/// The version's 3:4 cover: a PNG named `*cover*` that really is 3:4,
/// `cover_3x4.png` first. None means shushu uses the first frame.
pub fn cover_3x4(project_dir: &Path, images: &[String]) -> Option<PathBuf> {
    cover_shaped(project_dir, images, (3, 4), "cover_3x4.png")
}

/// The version's 16:9 cover, `cover_16x9.png` first, for a YouTube
/// thumbnail; one over YouTube's 2 MB is left out.
pub fn cover_16x9(project_dir: &Path, images: &[String]) -> Option<PathBuf> {
    cover_shaped(project_dir, images, (16, 9), "cover_16x9.png")
        .filter(|p| std::fs::metadata(p).is_ok_and(|m| m.len() <= THUMBNAIL_MAX_BYTES))
}

const THUMBNAIL_MAX_BYTES: u64 = 2 * 1024 * 1024;

fn cover_shaped(
    project_dir: &Path,
    images: &[String],
    (rw, rh): (u64, u64),
    preferred: &str,
) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = images
        .iter()
        .filter(|p| {
            let name = Path::new(p)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            name.contains("cover") && name.ends_with(".png")
        })
        .map(|p| project_dir.join(p))
        .filter(|p| png_size(p).is_some_and(|(w, h)| w > 0 && w * rh == h * rw))
        .collect();
    found.sort_by_key(|p| {
        (
            p.file_name().and_then(|n| n.to_str()) != Some(preferred),
            p.clone(),
        )
    });
    found.into_iter().next()
}

pub(super) fn png_size(path: &Path) -> Option<(u64, u64)> {
    use std::io::Read;
    let mut head = [0u8; 24];
    std::fs::File::open(path).ok()?.read_exact(&mut head).ok()?;
    if &head[..8] != b"\x89PNG\r\n\x1a\n" || &head[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(head[16..20].try_into().ok()?) as u64;
    let h = u32::from_be_bytes(head[20..24].try_into().ok()?) as u64;
    Some((w, h))
}

/// A draft or a post that runs longer than this is taken down; a post
/// cut short this way ends as Unknown, like any other.
const RUN_LIMIT: Duration = Duration::from_secs(15 * 60);
/// How long one shushu call may take while posting: shushu waits up to an
/// hour for a large YouTube upload, past bp's default of 300 s.
const SHUSHU_CALL_LIMIT: Duration = Duration::from_secs(65 * 60);
/// A post gets the longest shushu call plus time for the model around it.
const POST_LIMIT: Duration = Duration::from_secs(80 * 60);

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Draft,
    Post,
}

/// A publication recorded and validated, ready for the post call.
struct PreparedPublish {
    publication: Publication,
    dir: PathBuf,
    images: Vec<String>,
    video: PathBuf,
    cover: Option<PathBuf>,
}

/// Keep every attempted call, including calls cut off before a result. The
/// platform lookup still has the final say, even after an apparent success.
#[derive(Default)]
struct PostCalls {
    ids: Vec<String>,
    results: Vec<Option<(bool, String)>>,
}

impl PostCalls {
    fn start(&mut self, id: &Value) {
        self.ids.push(id.as_str().unwrap_or_default().to_string());
        self.results.push(None);
    }

    fn finish(&mut self, id: &Value, failed: bool, content: &Value) {
        let Some(i) = self
            .ids
            .iter()
            .position(|s| s == id.as_str().unwrap_or_default())
        else {
            return;
        };
        let text = content
            .as_str()
            .or_else(|| content["message"].as_str())
            .or_else(|| content[0]["text"].as_str())
            .unwrap_or("发布工具未返回详情");
        self.results[i] = Some((failed, text.into()));
    }

    /// True only when an upload starts (for the progress indicator).
    fn observe(&mut self, e: &Value, tool: &str) -> bool {
        let matches =
            |name: &Value| name.as_str().and_then(|s| s.rsplit("__").next()) == Some(tool);
        let before = self.ids.len();
        match e["type"].as_str().unwrap_or_default() {
            "tool_execution_start" if matches(&e["name"]) => self.start(&e["id"]),
            "tool_execution_end" if matches(&e["name"]) => {
                self.finish(&e["id"], e["is_error"] == true, &e["output"])
            }
            "assistant" | "user" => {
                for block in e["message"]["content"].as_array().into_iter().flatten() {
                    if block["type"] == "tool_use" && matches(&block["name"]) {
                        self.start(&block["id"]);
                    } else if block["type"] == "tool_result" {
                        self.finish(
                            &block["tool_use_id"],
                            block["is_error"] == true,
                            &block["content"],
                        );
                    }
                }
            }
            "item.started" | "item.completed" if e["item"]["type"] == "mcp_tool_call" => {
                let item = &e["item"];
                if matches(&item["tool"]) {
                    if e["type"] == "item.started" || !self.ids.iter().any(|id| item["id"] == *id) {
                        self.start(&item["id"]);
                    }
                    if e["type"] == "item.completed" {
                        let failed = item["status"] == "failed"
                            || !item["error"].is_null()
                            || item["result"]["isError"] == true;
                        let content = if !item["error"].is_null() {
                            &item["error"]
                        } else {
                            &item["result"]["content"]
                        };
                        self.finish(&item["id"], failed, content);
                    }
                }
            }
            _ => {}
        }
        self.ids.len() > before
    }
}

/// What one agent left behind: its text, whether it exited cleanly, and what
/// each post call (`xhs_publish_note`, `channels_publish`, `douyin_publish`, `bilibili_publish`, `youtube_publish`) really returned (`None`: no result came).
/// A direct call has no text markers: `direct` says how certain its outcome is.
#[derive(Default)]
struct Outcome {
    text: String,
    success: bool,
    posts: Vec<Option<(bool, String)>>,
    /// The post tool was called by amux itself, not through bp.
    direct: bool,
    /// The direct call failed before a post could be checked.
    direct_error: Option<String>,
    /// A launch or MCP check failure is certain: no post was attempted.
    start_error: Option<String>,
    /// The agent's stderr, so a process that dies before calling the tool can say why.
    stderr: String,
}

impl Outcome {
    fn not_started(reason: &str) -> Self {
        Self {
            start_error: Some(reason.into()),
            ..Self::default()
        }
    }

    /// A person-readable reason for a post that never reached the platform:
    /// the agent's own last words (stderr, then its reply), or a plain
    /// statement that it never called the tool.
    fn agent_tail(&self) -> String {
        let detail = if self.stderr.trim().is_empty() {
            self.text.trim()
        } else {
            self.stderr.trim()
        };
        detail
            .chars()
            .rev()
            .take(400)
            .collect::<String>()
            .chars()
            .rev()
            .collect()
    }

    fn agent_failure(&self) -> String {
        let tail = self.agent_tail();
        if tail.is_empty() {
            "发布 agent 没有调用发布工具就退出了".into()
        } else {
            format!("发布 agent 没有调用发布工具就退出了：{tail}")
        }
    }

    /// Why nothing can have gone out, if that is certain: no post call was
    /// made at all, or every one came back as an error that is not a
    /// timeout. Anything else may have reached Xiaohongshu.
    fn surely_not_posted(&self, said: Option<&str>) -> Option<String> {
        if !self.success {
            return None;
        }
        if self.posts.is_empty() {
            return said.map(str::to_string);
        }
        let mut why = None;
        for call in &self.posts {
            let (true, out) = call.as_ref()? else {
                return None;
            };
            let lower = out.to_lowercase();
            if lower.contains("timed out") || lower.contains("timeout") || out.contains("超时") {
                return None;
            }
            why.get_or_insert_with(|| out.trim().chars().take(200).collect());
        }
        why
    }
}

impl RunManager {
    /// The configured shushu, or why there is none.
    pub fn shushu(&self) -> Result<Shushu, CreationError> {
        let (url, token) = self
            .inner
            .cfg
            .publishing_mcp()
            .ok_or(CreationError::NoShushu)?;
        Ok(Shushu::new(url, Some(token)))
    }

    fn broadcast_publication(&self, name: &str, p: &Publication) {
        let _ = self
            .inner
            .tx
            .send(json!({"type": "publication", "project": name, "publication": p.api_json()}));
    }

    /// Nothing else may be going on in the project.
    fn check_idle(st: &super::runner::ProjectState) -> Result<(), CreationError> {
        // One publication at a time; the chat itself may keep going.
        if st.publishing() {
            return Err(CreationError::Publishing);
        }
        if st.rec.publications.iter().any(|p| p.status.is_active()) {
            return Err(CreationError::Busy);
        }
        Ok(())
    }

    /// The version's video, failing when it has none.
    /// The version to post to `platform`: the one asked for if its shape
    /// fits, else the newest that does (哔哩哔哩 / YouTube landscape,
    /// 小红书 / 抖音 / 视频号 portrait).
    async fn version_for(
        p: &ProjectRef,
        version: &str,
        platform: &str,
    ) -> Result<index::VersionInfo, CreationError> {
        let asked = Self::video_of(p, version)?;
        if Self::fits(p, &asked, platform).await {
            return Ok(asked);
        }
        for v in index::versions(&p.dir).into_iter().rev() {
            if !v.outputs.is_empty() && Self::fits(p, &v, platform).await {
                return Ok(v);
            }
        }
        Err(CreationError::Invalid(format!(
            "{}要{}的视频，这条作品还没有，先做一版再发",
            label(platform),
            shape_name(platform)
        )))
    }

    /// Whether the version's video has the shape `platform` takes. A video
    /// whose size can't be read is let through.
    async fn fits(p: &ProjectRef, v: &index::VersionInfo, platform: &str) -> bool {
        match super::cover::video_size(&p.dir.join(&v.outputs[0])).await {
            Some((w, h)) => (w > h) == wants_landscape(platform),
            None => true,
        }
    }

    /// The error for posting `v` where its shape doesn't fit, if it doesn't.
    async fn check_fits(
        p: &ProjectRef,
        v: &index::VersionInfo,
        platform: &str,
    ) -> Result<(), CreationError> {
        if Self::fits(p, v, platform).await {
            return Ok(());
        }
        Err(CreationError::Invalid(format!(
            "{}要{}的视频，{} 不是",
            label(platform),
            shape_name(platform),
            v.version
        )))
    }

    fn video_of(p: &ProjectRef, version: &str) -> Result<index::VersionInfo, CreationError> {
        let v = index::versions(&p.dir)
            .into_iter()
            .find(|v| v.version == version)
            .ok_or(CreationError::NotFound)?;
        if v.outputs.is_empty() {
            return Err(CreationError::Invalid("这一版没有视频".into()));
        }
        Ok(v)
    }

    /// The draft prompt; with `revise`, the last draft and what to change.
    fn draft_prompt_for(
        platform: &str,
        p: &ProjectRef,
        v: &index::VersionInfo,
        revise: Option<(&str, &str, &[String], &str)>,
    ) -> String {
        let brief = std::fs::read_to_string(p.dir.join("brief.md")).unwrap_or_default();
        let docs: Vec<(String, String)> = v
            .docs
            .iter()
            .filter_map(|d| Some((d.clone(), std::fs::read_to_string(p.dir.join(d)).ok()?)))
            .collect();
        let prompt = draft_prompt(platform, &index::title(&p.dir), &brief, &docs);
        match revise {
            Some((title, desc, tags, ask)) => format!(
                "{prompt}\n\n## 上一稿\n\n标题：{title}\n\n{desc}{}\n\n## 用户要的改动\n\n{ask}\n\n照这个改动在上一稿上改，没提到的地方保持不变；输出格式同上。",
                if tags.is_empty() {
                    String::new()
                } else {
                    format!("\n\n标签：{}", tags.join("、"))
                }
            ),
            None => prompt,
        }
    }

    /// The bp config for a post: the user's own, plus shushu. Nothing else
    /// bp runs can reach shushu's write tools.
    fn posting_config(&self, platform: &str) -> std::io::Result<PathBuf> {
        let (url, token) = self
            .inner
            .cfg
            .publishing_mcp()
            .ok_or_else(|| std::io::Error::other("请在拍板中开启本机 MCP 服务"))?;
        let global = std::env::var_os("BP_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".config/bp"));
        let dir = self.inner.store.dir().join("bp-posting");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        for e in std::fs::read_dir(&global).into_iter().flatten().flatten() {
            if e.file_name() != "config.toml" {
                let _ = std::os::unix::fs::symlink(e.path(), dir.join(e.file_name()));
            }
        }
        let own = std::fs::read_to_string(global.join("config.toml")).unwrap_or_default();
        let shushu = format!(
            "\n[mcp.shushu]\nurl = {}\nheaders = {{ Authorization = {} }}\nenabled = true\ndescription = \"薯薯：{}发布\"\ncall_timeout_secs = {}\n",
            json!(super::shushu::endpoint(&url, platform)),
            json!(format!("Bearer {token}")),
            label(platform),
            SHUSHU_CALL_LIMIT.as_secs(),
        );
        std::fs::write(
            dir.join("config.toml"),
            without_table(&own, "[mcp.shushu]") + &shushu,
        )?;
        Ok(dir)
    }

    /// A new publication of `version` to the account, drafting at once.
    pub async fn start_draft(
        &self,
        name: &str,
        version: &str,
        account_id: &str,
        nickname: &str,
        request: &str,
    ) -> Result<Publication, CreationError> {
        self.shushu()?;
        let p = self.project(name)?;
        let platform = platform_of(account_id);
        let v = Self::version_for(&p, version, platform).await?;
        let version = v.version.as_str();
        let prompt = Self::draft_prompt_for(platform, &p, &v, None);
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        Self::check_idle(st)?;
        if st.rec.publications.iter().any(|p| {
            p.status == PubStatus::Unknown && p.version == version && p.account_id == account_id
        }) {
            return Err(CreationError::Invalid(
                "这个账号上一条还不确定发没发出去，先核对一次".into(),
            ));
        }
        let mut publication =
            Publication::new(new_id(), version.into(), account_id.into(), nickname.into());
        publication.platform = platform.into();
        let request = request.trim();
        let asked = format!("发到{}", label(platform));
        publication
            .entries
            .push(PubEntry::request(if request.is_empty() {
                &asked
            } else {
                request
            }));
        st.rec.publications.push(publication.clone());
        self.save(name, st);
        drop(map);
        self.broadcast_publication(name, &publication);
        self.spawn(name, &publication.id, Step::Draft, prompt);
        Ok(publication)
    }

    /// Write the draft again, for the same version and account; with an
    /// instruction, by changing the last draft as asked.
    pub async fn redraft(
        &self,
        name: &str,
        id: &str,
        instruction: Option<String>,
    ) -> Result<Publication, CreationError> {
        let p = self.project(name)?;
        let current = self.publication(name, id)?;
        let v = Self::video_of(&p, &current.version)?;
        let ask = instruction
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let prompt = match &ask {
            Some(ask) if !current.title.is_empty() => Self::draft_prompt_for(
                &current.platform,
                &p,
                &v,
                Some((&current.title, &current.desc, &current.tags, ask)),
            ),
            _ => Self::draft_prompt_for(&current.platform, &p, &v, None),
        };
        let updated = self.update(name, id, |st, pubn| {
            Self::check_idle(st)?;
            if !matches!(
                pubn.status,
                PubStatus::Drafted | PubStatus::DraftFailed | PubStatus::Failed
            ) {
                return Err(CreationError::Invalid("这条已经发出或正在处理".into()));
            }
            pubn.status = PubStatus::Drafting;
            pubn.error = None;
            pubn.stopping = false;
            pubn.entries
                .push(PubEntry::request(ask.as_deref().unwrap_or("重写一份")));
            Ok(())
        })?;
        self.spawn(name, id, Step::Draft, prompt);
        Ok(updated)
    }

    /// Post to another account; only before posting (or after a failure).
    pub async fn set_account(
        &self,
        name: &str,
        id: &str,
        account_id: &str,
        nickname: &str,
    ) -> Result<Publication, CreationError> {
        let p = self.project(name)?;
        let v = Self::video_of(&p, &self.publication(name, id)?.version)?;
        Self::check_fits(&p, &v, platform_of(account_id)).await?;
        self.update(name, id, |_, p| {
            if !matches!(
                p.status,
                PubStatus::Drafted | PubStatus::DraftFailed | PubStatus::Failed
            ) {
                return Err(CreationError::Invalid("这条现在不能换账号".into()));
            }
            p.account_id = account_id.into();
            p.nickname = nickname.into();
            p.platform = platform_of(account_id).into();
            Ok(())
        })
    }

    /// The shared front half of both post paths: validate the copy and video,
    /// record the publication, and say where its files are.
    #[allow(clippy::too_many_arguments)]
    async fn prepare_publish(
        &self,
        name: &str,
        version: &str,
        account_id: &str,
        nickname: &str,
        title: String,
        desc: String,
        public: bool,
        request: &str,
    ) -> Result<PreparedPublish, CreationError> {
        // Each platform's own rules (抖音 titles run to 30, 视频号's short title 6–16).
        check_draft_for(platform_of(account_id), &title, &desc).map_err(CreationError::Invalid)?;
        let tags = planned_tags(platform_of(account_id), &desc).map_err(CreationError::Invalid)?;
        self.shushu()?;
        let p = self.project(name)?;
        let v = Self::video_of(&p, version)?;
        Self::check_fits(&p, &v, platform_of(account_id)).await?;
        let video = p.dir.join(&v.outputs[0]);
        let cover = cover_3x4(&p.dir, &v.images);
        let title = title.trim().to_string();
        let mut publication =
            Publication::new(new_id(), version.into(), account_id.into(), nickname.into());
        publication.entries.push(PubEntry::request(request));
        publication.entries.push(PubEntry::draft(&title, &desc));
        publication.title = title.clone();
        publication.desc = desc.clone();
        publication.platform = platform_of(account_id).into();
        publication.tags = tags;
        publication.public = public;
        publication.status = PubStatus::Publishing;
        publication.publish_started_at = Some(crate::serve::server::now_iso());
        {
            let mut map = self.lock();
            let st = self.state(&mut map, name);
            Self::check_idle(st)?;
            st.rec.publications.push(publication.clone());
            self.save(name, st);
        }
        self.broadcast_publication(name, &publication);
        Ok(PreparedPublish {
            publication,
            dir: p.dir,
            images: v.images,
            video,
            cover,
        })
    }

    /// Post now, with copy settled elsewhere (a 运营 day the user confirmed):
    /// no draft step, straight to posting, `public` as asked. Chat publishing
    /// goes through the agent; 运营 uses `publish_now_direct`.
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub async fn publish_now(
        &self,
        name: &str,
        version: &str,
        account_id: &str,
        nickname: &str,
        title: String,
        desc: String,
        public: bool,
        request: &str,
    ) -> Result<Publication, CreationError> {
        let PreparedPublish {
            publication,
            dir,
            images,
            video,
            cover,
        } = self
            .prepare_publish(
                name, version, account_id, nickname, title, desc, public, request,
            )
            .await?;
        if takes_cover_frame(&publication.platform) {
            let out = self
                .inner
                .store
                .dir()
                .join("covered")
                .join(format!("{name}-{version}.mp4"));
            let id = publication.id.clone();
            self.spawn_covered_post(
                name,
                &id,
                &dir,
                &images,
                video,
                out,
                publication.clone(),
                public,
            );
        } else {
            let prompt = publish_prompt(
                &publication.platform,
                account_id,
                &publication.title,
                &publication.desc,
                &publication.tags,
                &video,
                cover.as_deref(),
                public,
            );
            self.spawn(name, &publication.id, Step::Post, prompt);
        }
        Ok(publication)
    }

    /// A 运营 post: call the same shushu tool bp would have called, without the
    /// model. The agent has failed to call it often enough that a fixed prompt
    /// is not a reliable way to publish.
    #[allow(clippy::too_many_arguments)]
    pub async fn publish_now_direct(
        &self,
        name: &str,
        version: &str,
        account_id: &str,
        nickname: &str,
        title: String,
        desc: String,
        public: bool,
        request: &str,
    ) -> Result<Publication, CreationError> {
        let PreparedPublish {
            publication,
            dir,
            images,
            video,
            cover,
        } = self
            .prepare_publish(
                name, version, account_id, nickname, title, desc, public, request,
            )
            .await?;
        if takes_cover_frame(&publication.platform) {
            let out = self
                .inner
                .store
                .dir()
                .join("covered")
                .join(format!("{name}-{version}.mp4"));
            let id = publication.id.clone();
            self.spawn_covered_post_direct(
                name,
                &id,
                &dir,
                &images,
                video,
                out,
                publication.clone(),
                public,
            );
        } else {
            let (tool, args, _) = publish_request(
                &publication.platform,
                account_id,
                &publication.title,
                &publication.desc,
                &publication.tags,
                &video,
                cover.as_deref(),
                public,
            );
            self.spawn_direct(
                name,
                &publication.id,
                publication.platform.clone(),
                tool,
                args,
            );
        }
        Ok(publication)
    }

    /// Post what the user confirmed. Only from a draft or a reported failure:
    /// an unknown outcome may already be out.
    pub async fn confirm_publish(
        &self,
        name: &str,
        id: &str,
        title: String,
        desc: String,
        tags: Option<Vec<String>>,
    ) -> Result<Publication, CreationError> {
        // The copy is checked first; an unknown id is found out just after.
        let (platform, drafted_tags) = self
            .publication(name, id)
            .map(|p| (p.platform, p.tags))
            .unwrap_or_default();
        check_draft_for(&platform, &title, &desc).map_err(CreationError::Invalid)?;
        // Tags not sent (a client that doesn't show them) are the draft's.
        let tags = tidy_tags(&tags.unwrap_or(drafted_tags));
        if platform == "bilibili" {
            check_tags(&tags).map_err(CreationError::Invalid)?;
        } else if platform == "youtube" {
            check_youtube_tags(&tags).map_err(CreationError::Invalid)?;
        }
        self.shushu()?;
        let p = self.project(name)?;
        let version = self.publication(name, id)?.version;
        let v = Self::video_of(&p, &version)?;
        Self::check_fits(&p, &v, &platform).await?;
        let video = p.dir.join(&v.outputs[0]);
        let cover = if platform == "youtube" {
            cover_16x9(&p.dir, &v.images)
        } else {
            cover_3x4(&p.dir, &v.images)
        };
        let title = title.trim().to_string();
        // A failure reported earlier may still have gone out late: look
        // before posting a second one.
        let before = self.publication(name, id)?;
        if before.status == PubStatus::Failed && before.publish_started_at.is_some() {
            if let Ok(Some(n)) = self.shushu()?.find_note(&before, since(&before)).await {
                return self.update(name, id, |_, p| {
                    mark_published(p, n);
                    Ok(())
                });
            }
        }
        let updated = self.update(name, id, |st, pubn| {
            Self::check_idle(st)?;
            // A 运营 post is confirmed on its day, never re-posted from a chat.
            if pubn.public {
                return Err(CreationError::Invalid(
                    "这是运营计划的定时发布，在运营里处理".into(),
                ));
            }
            if !matches!(pubn.status, PubStatus::Drafted | PubStatus::Failed) {
                return Err(CreationError::Invalid(match pubn.status {
                    PubStatus::Unknown => "不确定上一次发没发出去，先核对一次".into(),
                    _ => "这条现在不能发".into(),
                }));
            }
            pubn.title = title.clone();
            pubn.desc = desc.clone();
            pubn.tags = tags.clone();
            pubn.status = PubStatus::Publishing;
            pubn.error = None;
            pubn.stopping = false;
            pubn.publish_started_at = Some(crate::serve::server::now_iso());
            Ok(())
        })?;
        if takes_cover_frame(&updated.platform) {
            let out = self
                .inner
                .store
                .dir()
                .join("covered")
                .join(format!("{name}-{version}.mp4"));
            self.spawn_covered_post(
                name,
                id,
                &p.dir,
                &v.images,
                video,
                out,
                updated.clone(),
                POST_PUBLIC,
            );
        } else {
            let prompt = publish_prompt(
                &updated.platform,
                &updated.account_id,
                &title,
                &desc,
                &updated.tags,
                &video,
                cover.as_deref(),
                POST_PUBLIC,
            );
            self.spawn(name, id, Step::Post, prompt);
        }
        Ok(updated)
    }

    /// Merge the cover into the video, then post the merged copy. A merge
    /// that fails means nothing went out.
    #[allow(clippy::too_many_arguments)]
    fn spawn_covered_post(
        &self,
        name: &str,
        id: &str,
        project_dir: &Path,
        images: &[String],
        video: PathBuf,
        out: PathBuf,
        pubn: Publication,
        public: bool,
    ) {
        let me = self.clone();
        let (name, id) = (name.to_string(), id.to_string());
        let (dir, images) = (project_dir.to_path_buf(), images.to_vec());
        tokio::spawn(async move {
            let _ = me.update(&name, &id, |_, p| {
                p.stage = Some("合成封面".into());
                Ok(())
            });
            let video = match super::cover::with_cover(&dir, &images, &video, &out).await {
                Ok(merged) => merged.unwrap_or(video),
                Err(e) => {
                    let _ = me.update(&name, &id, |_, p| {
                        p.status = PubStatus::Failed;
                        p.stage = None;
                        p.error = Some(e);
                        Ok(())
                    });
                    return;
                }
            };
            let prompt = publish_prompt(
                &pubn.platform,
                &pubn.account_id,
                &pubn.title,
                &pubn.desc,
                &pubn.tags,
                &video,
                None,
                public,
            );
            let outcome = me.run_publication(&name, &id, Step::Post, &prompt).await;
            me.settle(&name, &id, Step::Post, outcome).await;
        });
    }

    /// Merge the cover, then call shushu's publish tool directly (no bp).
    #[allow(clippy::too_many_arguments)]
    fn spawn_covered_post_direct(
        &self,
        name: &str,
        id: &str,
        project_dir: &Path,
        images: &[String],
        video: PathBuf,
        out: PathBuf,
        pubn: Publication,
        public: bool,
    ) {
        let me = self.clone();
        let (name, id) = (name.to_string(), id.to_string());
        let (dir, images) = (project_dir.to_path_buf(), images.to_vec());
        tokio::spawn(async move {
            let _ = me.update(&name, &id, |_, p| {
                p.stage = Some("合成封面".into());
                Ok(())
            });
            let video = match super::cover::with_cover(&dir, &images, &video, &out).await {
                Ok(merged) => merged.unwrap_or(video),
                Err(e) => {
                    let _ = me.update(&name, &id, |_, p| {
                        p.status = PubStatus::Failed;
                        p.stage = None;
                        p.error = Some(e);
                        Ok(())
                    });
                    return;
                }
            };
            let (tool, args, _) = publish_request(
                &pubn.platform,
                &pubn.account_id,
                &pubn.title,
                &pubn.desc,
                &pubn.tags,
                &video,
                None,
                public,
            );
            let outcome = me.run_publish_direct(&pubn.platform, tool, args).await;
            me.settle(&name, &id, Step::Post, outcome).await;
        });
    }

    /// Call shushu's publish tool directly and settle on what the platform shows.
    fn spawn_direct(
        &self,
        name: &str,
        id: &str,
        platform: String,
        tool: &'static str,
        args: serde_json::Value,
    ) {
        let me = self.clone();
        let (name, id) = (name.to_string(), id.to_string());
        tokio::spawn(async move {
            let _ = me.update(&name, &id, |_, p| {
                p.stage = Some("调用薯薯发布".into());
                Ok(())
            });
            let outcome = me.run_publish_direct(&platform, tool, args).await;
            me.settle(&name, &id, Step::Post, outcome).await;
        });
    }

    /// The direct post call. 薯薯 uploads the whole video before answering, so
    /// `Shushu::publish` waits up to 45 minutes.
    async fn run_publish_direct(
        &self,
        platform: &str,
        tool: &str,
        args: serde_json::Value,
    ) -> Outcome {
        let shushu = match self.shushu() {
            Ok(s) => s.on(platform),
            Err(_) => {
                return Outcome {
                    direct: true,
                    direct_error: Some(crate::serve::creation::shushu::MCP_SETUP.into()),
                    ..Outcome::default()
                }
            }
        };
        match shushu.publish(tool, args).await {
            Ok(value) => Outcome {
                direct: true,
                success: true,
                text: format!("直接调用 {tool} 成功：{value}"),
                ..Outcome::default()
            },
            Err(ShushuError::Tool(message)) => Outcome {
                direct: true,
                success: true,
                direct_error: Some(message),
                ..Outcome::default()
            },
            Err(error) => Outcome {
                direct: true,
                success: false,
                direct_error: Some(error.message()),
                ..Outcome::default()
            },
        }
    }

    /// Stop a draft or post that is running: kill its agent first (so it can't
    /// retry), then have 薯薯 close the page it uploads in. settle records it.
    pub async fn stop_publication(
        &self,
        name: &str,
        id: &str,
    ) -> Result<Publication, CreationError> {
        let p = self.update(name, id, |_, p| {
            if !p.status.is_active() {
                return Err(CreationError::Invalid("这条现在没在写文案或发布".into()));
            }
            p.stopping = true;
            p.stage = Some("正在停止".into());
            Ok(())
        })?;
        if let Some(pgid) = p.pgid {
            unsafe { libc::killpg(pgid, libc::SIGKILL) };
        }
        if p.status == PubStatus::Publishing {
            if let Ok(s) = self.shushu() {
                let _ = s
                    .call("publish_cancel", json!({ "accountId": p.account_id }))
                    .await;
            }
        }
        Ok(p)
    }

    /// A direct publish can outlive the HTTP answer (the app keeps uploading
    /// after the connection reports done). Look at the platform for a
    /// publication still marked Publishing, and adopt the post if it is up.
    pub async fn reconcile_publishing(
        &self,
        name: &str,
        id: &str,
    ) -> Result<Option<Publication>, CreationError> {
        let p = self.publication(name, id)?;
        if p.status != PubStatus::Publishing {
            return Ok(None);
        }
        let found = self
            .shushu()?
            .find_note(&p, since(&p))
            .await
            .map_err(|e| CreationError::Shushu(e.message()))?;
        Ok(match found {
            Some(n) => Some(self.update(name, id, |_, p| {
                mark_published(p, n);
                Ok(())
            })?),
            None => None,
        })
    }

    /// Look on the platform again for a post whose outcome was unknown.
    pub async fn verify_publication(
        &self,
        name: &str,
        id: &str,
    ) -> Result<Publication, CreationError> {
        let shushu = self.shushu()?;
        let pubn = self.publication(name, id)?;
        if !matches!(
            pubn.status,
            PubStatus::Unknown | PubStatus::Published | PubStatus::Failed
        ) {
            return Err(CreationError::Invalid("这条还没发".into()));
        }
        let found = shushu
            .find_note(&pubn, since(&pubn))
            .await
            .map_err(|e| CreationError::Shushu(e.message()))?;
        self.update(name, id, |_, p| {
            match found {
                Some(n) => mark_published(p, n),
                None if p.status == PubStatus::Unknown => {
                    p.error = Some(format!(
                        "还没在{}上找到这条，去 App 里看一眼",
                        label(&p.platform)
                    ))
                }
                None => {}
            }
            Ok(())
        })
    }

    /// The user looked on the platform and the post is not there: it may be
    /// posted again.
    pub async fn mark_not_posted(
        &self,
        name: &str,
        id: &str,
    ) -> Result<Publication, CreationError> {
        self.update(name, id, |_, p| {
            if p.status != PubStatus::Unknown {
                return Err(CreationError::Invalid("这条不是「结果不明」".into()));
            }
            p.status = PubStatus::Failed;
            p.error = Some(format!("你确认过{}上没有这条", label(&p.platform)));
            Ok(())
        })
    }

    fn publication(&self, name: &str, id: &str) -> Result<Publication, CreationError> {
        let mut map = self.lock();
        self.state(&mut map, name)
            .rec
            .publications
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or(CreationError::NotFound)
    }

    /// Change one publication under the lock, then save and tell the phone.
    fn update(
        &self,
        name: &str,
        id: &str,
        f: impl FnOnce(&super::runner::ProjectState, &mut Publication) -> Result<(), CreationError>,
    ) -> Result<Publication, CreationError> {
        let mut map = self.lock();
        let st = self.state(&mut map, name);
        let i = st
            .rec
            .publications
            .iter()
            .position(|p| p.id == id)
            .ok_or(CreationError::NotFound)?;
        let mut p = st.rec.publications[i].clone();
        f(st, &mut p)?;
        st.rec.publications[i] = p.clone();
        self.save(name, st);
        drop(map);
        self.broadcast_publication(name, &p);
        Ok(p)
    }

    fn spawn(&self, name: &str, id: &str, step: Step, prompt: String) {
        let me = self.clone();
        let (name, id) = (name.to_string(), id.to_string());
        tokio::spawn(async move {
            let outcome = me.run_publication(&name, &id, step, &prompt).await;
            me.settle(&name, &id, step, outcome).await;
        });
    }

    async fn run_publication(&self, name: &str, id: &str, step: Step, prompt: &str) -> Outcome {
        let Ok(publication) = self.publication(name, id) else {
            return Outcome::default();
        };
        if publication.stopping {
            return Outcome::default();
        }
        let cfg = self.config();
        let agent = cfg.helper_agent();
        let (job, limit) = match step {
            Step::Draft => (Job::Text, RUN_LIMIT),
            Step::Post => (Job::Post, POST_LIMIT),
        };
        let mut cmd = agent.command(cfg, job, &cfg.model, prompt, None);
        let platform = &publication.platform;
        let tool = publish_tool(platform);
        let mcp = match (step, agent) {
            (Step::Draft, _) => None,
            (Step::Post, Agent::Bp) => {
                match self.posting_config(platform) {
                    Ok(dir) => {
                        cmd.env("BP_CONFIG_DIR", dir);
                    }
                    Err(_) => return Outcome::not_started("无法配置发布 MCP，请检查本机 MCP 服务"),
                }
                None
            }
            (Step::Post, Agent::Agy) => return Outcome::not_started(
                "agy 无法接入本次发布的 MCP 工具，请在「设置 → 作品库」选择 Claude Code 或 Codex",
            ),
            (Step::Post, _) => {
                let Some((url, token)) = cfg.publishing_mcp() else {
                    return Outcome::not_started("请在「设置 → 给 AI 用」开启本机 MCP 服务");
                };
                Some(Mcp {
                    name: "shushu",
                    url: super::shushu::endpoint(&url, platform),
                    token,
                    tools: vec![tool],
                    timeout: SHUSHU_CALL_LIMIT,
                })
            }
        };
        let mut calls = PostCalls::default();
        let reply = helper::run(
            agent,
            cmd,
            mcp.as_ref(),
            limit,
            |pgid| {
                let stopping = self
                    .update(name, id, |_, p| {
                        p.pgid = Some(pgid);
                        Ok(())
                    })
                    .is_ok_and(|p| p.stopping);
                if stopping {
                    unsafe { libc::killpg(pgid, libc::SIGKILL) };
                }
            },
            |event| {
                if step == Step::Post && calls.observe(event, tool) {
                    let _ = self.update(name, id, |_, p| {
                        p.stage = Some("上传并提交".into());
                        Ok(())
                    });
                }
            },
        )
        .await;
        if !reply.started {
            return Outcome::not_started(reply.error.as_deref().unwrap_or("无法启动 Agent"));
        }
        Outcome {
            text: reply.text,
            success: reply.ok,
            posts: calls.results,
            stderr: reply.error.unwrap_or(reply.stderr),
            ..Default::default()
        }
    }

    async fn settle(&self, name: &str, id: &str, step: Step, out: Outcome) {
        // A late settle must not undo a post that the reconcile tick already
        // saw on the platform.
        if step == Step::Post
            && self
                .publication(name, id)
                .is_ok_and(|p| p.status == PubStatus::Published)
        {
            return;
        }
        let m = markers(&out.text);
        if step == Step::Draft {
            let _ = self.update(name, id, |_, p| {
                p.pgid = None;
                if std::mem::take(&mut p.stopping) {
                    p.stage = None;
                    // Back to the draft there was before, if any.
                    p.status = if p.title.is_empty() {
                        PubStatus::DraftFailed
                    } else {
                        PubStatus::Drafted
                    };
                    p.error = Some("已停止写文案".into());
                    return Ok(());
                }
                match m.draft {
                    Some((title, desc, tags))
                        if out.success || self.config().helper_agent() == Agent::Bp =>
                    {
                        p.status = PubStatus::Drafted;
                        let mut entry = PubEntry::draft(&title, &desc);
                        entry.tags = tags.clone();
                        p.entries.push(entry);
                        p.title = title;
                        p.desc = desc;
                        p.tags = tags;
                    }
                    _ => {
                        p.status = PubStatus::DraftFailed;
                        p.error = Some(out.start_error.unwrap_or_else(|| {
                            if self.config().helper_agent() != Agent::Bp && !out.stderr.is_empty() {
                                out.stderr
                            } else {
                                "没写出文案，再试一次".into()
                            }
                        }));
                    }
                }
                Ok(())
            });
            return;
        }
        if let Some(error) = out.start_error {
            let _ = self.update(name, id, |_, p| {
                p.status = PubStatus::Failed;
                p.stage = None;
                p.stopping = false;
                p.pgid = None;
                p.error = Some(error);
                Ok(())
            });
            return;
        }
        // Whatever the agent said, the post on the platform decides.
        let Ok(pubn) = self.update(name, id, |_, p| {
            p.stage = Some(format!("在{}上核对", label(&p.platform)));
            Ok(())
        }) else {
            return;
        };
        let found = match self.shushu() {
            Ok(s) => s
                .find_note(&pubn, since(&pubn))
                .await
                .map_err(|e| e.message()),
            Err(_) => Err(crate::serve::creation::shushu::MCP_SETUP.into()),
        };
        let not_posted = if out.direct {
            None
        } else {
            out.surely_not_posted(m.failed.as_deref())
        };
        let Ok(p) = self.update(name, id, |_, p| {
            p.pgid = None;
            p.stage = None;
            let stopped = std::mem::take(&mut p.stopping);
            match found {
                Ok(Some(n)) => mark_published(p, n),
                // publish_started_at stays, so posting again looks for it first.
                Ok(None) if stopped => {
                    p.status = PubStatus::Failed;
                    p.error = Some(format!("已停止发布，{}上没有这条", label(&p.platform)));
                }
                // A direct call that returned an error definitely did not post.
                Ok(None) if out.direct && out.direct_error.is_some() => {
                    p.status = PubStatus::Failed;
                    p.error = out.direct_error.clone();
                }
                // A direct call that returned 200 may still be visible late
                // (审核 / 列表延迟): keep it Unknown so the tick rechecks it.
                Ok(None) if out.direct => {
                    p.status = PubStatus::Unknown;
                    p.error = Some(format!(
                        "发布调用完成，但在{}上暂时没找到，稍后自动复查",
                        label(&p.platform)
                    ));
                }
                Ok(None) if not_posted.is_some() && m.published.is_none() => {
                    p.status = PubStatus::Failed;
                    p.error = not_posted;
                }
                // The agent exited cleanly without even starting the publish
                // call and without claiming it posted: nothing was uploaded.
                Ok(None)
                    if !out.direct
                        && out.success
                        && out.posts.is_empty()
                        && m.published.is_none() =>
                {
                    p.status = PubStatus::Failed;
                    p.error = Some(out.agent_failure());
                }
                Ok(None) => {
                    p.status = PubStatus::Unknown;
                    let tail = out.agent_tail();
                    p.error = Some(if m.published.is_some() {
                        format!("AI 说发好了，但在{}上没找到这条", label(&p.platform))
                    } else if !out.direct && !tail.is_empty() {
                        format!("发布中途断了，不确定发没发出去：{tail}")
                    } else {
                        "发布中途断了，不确定发没发出去".into()
                    });
                }
                Err(e) => {
                    p.status = PubStatus::Unknown;
                    p.error = Some(format!("发完没能核对：{e}"));
                }
            }
            Ok(())
        }) else {
            return;
        };
        if p.status == PubStatus::Published {
            if let Ok(proj) = self.project(name) {
                (self.inner.notifier)(
                    &index::title(&proj.dir),
                    &format!(
                        "已发到{} · {}（{}）",
                        label(&p.platform),
                        p.nickname,
                        if POST_PUBLIC || p.public || p.platform == "channels" {
                            "公开"
                        } else {
                            "仅自己可见"
                        }
                    ),
                    name,
                );
            }
        }
    }
}

/// `text` with the TOML table headed `header` taken out.
fn without_table(text: &str, header: &str) -> String {
    let mut out = String::new();
    let mut skipping = false;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            skipping = t == header;
        }
        if !skipping {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// From when to look for the note.
fn since(p: &Publication) -> chrono::DateTime<chrono::Utc> {
    p.publish_started_at
        .as_deref()
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.with_timezone(&chrono::Utc))
        .unwrap_or_else(chrono::Utc::now)
}

fn mark_published(p: &mut Publication, n: super::shushu::FoundNote) {
    p.status = PubStatus::Published;
    p.note_id = Some(n.id);
    p.url = Some(n.url).filter(|u| !u.is_empty());
    p.error = None;
    if p.published_at.is_none() {
        p.published_at = Some(crate::serve::server::now_iso());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn png(path: &Path, w: u32, h: u32) {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b).unwrap();
    }

    #[test]
    fn a_planned_posts_tags_come_from_its_hashtags() {
        let desc =
            "片段出自《小谢尔顿》。\n\n#少儿英语 #英语启蒙 #小谢尔顿 #看美剧学英语 #少儿英语";
        assert_eq!(
            hashtags(desc),
            vec!["少儿英语", "英语启蒙", "小谢尔顿", "看美剧学英语"]
        );
        assert!(hashtags("没有话题，# 也不算").is_empty());
        let many: String = (1..=12).map(|i| format!("#标签{i} ")).collect();
        assert_eq!(hashtags(&many).len(), 12);
        assert_eq!(planned_tags("bilibili", &many).unwrap().len(), 10);
        assert!(planned_tags("bilibili", "没有话题").is_err());
        assert!(planned_tags("douyin", "#抖音不单独发标签")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn draft_marker_parses_multiline_desc() {
        let m = markers("好的\n@@draft {\"title\":\"十个技巧\",\"desc\":\"第一段\\n\\n#微信\"}\n");
        assert_eq!(
            m.draft,
            Some((
                "十个技巧".to_string(),
                "第一段\n\n#微信".to_string(),
                vec![]
            ))
        );
        assert!(markers("@@draft {broken").draft.is_none());
    }

    #[test]
    fn publish_and_failed_markers() {
        let m = markers("发好了\n@@published 6a8462270000000033013960\n");
        assert_eq!(m.published.as_deref(), Some("6a8462270000000033013960"));
        assert!(m.failed.is_none());
        let m = markers("@@failed 账号已失效");
        assert_eq!(m.failed.as_deref(), Some("账号已失效"));
        assert!(m.published.is_none());
    }

    #[test]
    fn publish_prompt_carries_exact_args() {
        let video = Path::new("/v/projects/demo/x/builds/v004/x.mp4");
        let p = publish_prompt(
            "xiaohongshu",
            "xiaohongshu:a",
            "十个技巧",
            "正文\n#微信",
            &[],
            video,
            None,
            false,
        );
        assert!(p.contains("\"private\": true"), "{p}");
        assert!(p.contains("\"title\": \"十个技巧\""), "{p}");
        assert!(p.contains("/v/projects/demo/x/builds/v004/x.mp4"), "{p}");
        assert!(p.contains("\"accountId\": \"xiaohongshu:a\""), "{p}");
        assert!(!p.contains("\"cover\""), "{p}");
        assert!(p.contains("@@published") && p.contains("@@failed"), "{p}");
        let cover = Path::new("/v/c.png");
        let p = publish_prompt(
            "xiaohongshu",
            "xiaohongshu:a",
            "t",
            "d",
            &[],
            video,
            Some(cover),
            false,
        );
        assert!(p.contains("\"cover\": \"/v/c.png\""), "{p}");
    }

    #[test]
    fn draft_prompt_includes_brief_and_marker() {
        let p = draft_prompt(
            "xiaohongshu",
            "微信十个技巧",
            "## 诉求\n讲微信技巧",
            &[("builds/v004/script.md".into(), "台词一".into())],
        );
        assert!(p.contains("讲微信技巧") && p.contains("台词一"), "{p}");
        assert!(p.contains("@@draft"), "{p}");
        assert!(p.contains("20"), "{p}");
    }

    #[test]
    fn platforms_have_their_own_rules_and_words() {
        assert_eq!(platform_of("channels:1"), "channels");
        assert_eq!(platform_of("xiaohongshu:a"), "xiaohongshu");
        assert_eq!(label("channels"), "视频号");
        assert_eq!(label("xiaohongshu"), "小红书");
        assert_eq!(platform_of("douyin:3692"), "douyin");
        assert_eq!(label("douyin"), "抖音");
        assert!(check_draft_for("douyin", &"字".repeat(30), "d").is_ok());
        assert!(check_draft_for("douyin", &"字".repeat(31), "d").is_err());
        assert!(check_draft_for("douyin", " ", "d").is_err());
        let d = draft_prompt("douyin", "手相", "brief", &[]);
        assert!(
            d.contains("抖音") && d.contains("30") && !d.contains("小红书"),
            "{d}"
        );
        let dy = |public| {
            publish_prompt(
                "douyin",
                "douyin:1",
                "手相",
                "掌纹",
                &[],
                Path::new("/v.mp4"),
                None,
                public,
            )
        };
        assert!(
            dy(false).contains("douyin_publish")
                && dy(false).contains("\"visibility\": \"private\"")
        );
        assert!(dy(true).contains("\"visibility\": \"public\""));
        assert!(!dy(false).contains("\"images\""));
        assert!(
            check_draft_for("channels", "短标题", "d").is_err(),
            "6–16 字"
        );
        assert!(check_draft_for("channels", "手相到底准不准", "d").is_ok());
        assert!(check_draft_for("channels", "这是一个超过十六个字的视频号短标题啊", "d").is_err());
        assert!(check_draft_for("xiaohongshu", "短", "d").is_ok());
        let d = draft_prompt("channels", "手相", "brief", &[]);
        assert!(
            d.contains("视频号") && d.contains("短标题") && !d.contains("小红书"),
            "{d}"
        );
        let p = publish_prompt(
            "channels",
            "channels:1",
            "手相到底准不准",
            "掌纹是折痕",
            &[],
            Path::new("/v.mp4"),
            None,
            false,
        );
        assert!(
            p.contains("channels_publish") && p.contains("\"shortTitle\""),
            "{p}"
        );
        assert!(
            !p.contains("private") && !p.contains("xhs_publish_note"),
            "{p}"
        );
    }

    #[test]
    fn bilibili_has_its_own_rules_and_tags() {
        assert_eq!(platform_of("bilibili:1234"), "bilibili");
        assert_eq!(label("bilibili"), "哔哩哔哩");
        assert!(check_draft_for("bilibili", &"字".repeat(80), &"字".repeat(2000)).is_ok());
        assert!(check_draft_for("bilibili", &"字".repeat(81), "d").is_err());
        assert!(check_draft_for("bilibili", "标题", &"字".repeat(2001)).is_err());
        assert!(check_draft_for("bilibili", " ", "d").is_err());
        let d = draft_prompt("bilibili", "手相", "brief", &[]);
        assert!(
            d.contains("B 站")
                && d.contains("80")
                && d.contains("\"tags\"")
                && !d.contains("小红书"),
            "{d}"
        );
        let m = markers("@@draft {\"title\":\"手相\",\"desc\":\"掌纹\",\"tags\":[\" #手相 \",\"科普\",\"手相\",\"\"]}");
        assert_eq!(
            m.draft,
            Some((
                "手相".to_string(),
                "掌纹".to_string(),
                vec!["手相".to_string(), "科普".to_string()]
            ))
        );
        let tags = vec!["手相".to_string(), "科普".to_string()];
        assert!(check_tags(&tags).is_ok());
        assert!(check_tags(&[]).is_err());
        assert!(check_tags(&vec!["t".to_string(); 11]).is_err());
        assert!(check_tags(&["字".repeat(21)]).is_err());
        assert!(check_tags(&["a，b".to_string()]).is_err());
        let bl = |public| {
            publish_prompt(
                "bilibili",
                "bilibili:1",
                "手相",
                "掌纹",
                &tags,
                Path::new("/v.mp4"),
                None,
                public,
            )
        };
        let p = bl(false);
        assert!(
            p.contains("bilibili_publish") && p.contains("哔哩哔哩"),
            "{p}"
        );
        assert!(p.contains("\"visibility\": \"private\""), "{p}");
        assert!(p.contains("\"tid\": 21"), "{p}");
        assert!(p.contains("\"手相\",\n    \"科普\""), "{p}");
        assert!(!p.contains("\"cover\""), "{p}");
        assert!(bl(true).contains("\"visibility\": \"public\""));
    }

    #[test]
    fn kuaishou_toutiao_and_weibo_post_through_their_own_tools() {
        assert_eq!(platform_of("kuaishou:3369432401"), "kuaishou");
        assert_eq!(platform_of("toutiao:1701105581212680"), "toutiao");
        assert_eq!(platform_of("weibo:7367351291"), "weibo");
        assert_eq!(
            (label("kuaishou"), label("toutiao"), label("weibo")),
            ("快手", "今日头条", "微博")
        );
        assert_eq!(
            post_text(" 第一行 ", " 正文 #话题# "),
            "第一行\n正文 #话题#"
        );
        assert_eq!(post_text("只有标题", " "), "只有标题");
        // 快手 and 微博: a short first line, the whole text within the platform's limit.
        assert!(
            check_draft_for("kuaishou", "标题", &"字".repeat(KUAISHOU_CAPTION_MAX - 3)).is_ok()
        );
        assert!(check_draft_for("kuaishou", "标题", &"字".repeat(KUAISHOU_CAPTION_MAX)).is_err());
        assert!(check_draft_for("weibo", &"字".repeat(FIRST_LINE_MAX + 1), "d").is_err());
        assert!(check_draft_for("weibo", "标题", &"字".repeat(1500)).is_ok());
        // 今日头条: the title only, 1–30.
        assert!(check_draft_for("toutiao", &"字".repeat(TOUTIAO_TITLE_MAX), "").is_ok());
        assert!(check_draft_for("toutiao", &"字".repeat(TOUTIAO_TITLE_MAX + 1), "").is_err());
        assert!(draft_prompt("weibo", "手相", "brief", &[]).contains("#话题#"));
        let post = |platform: &str, account: &str| {
            publish_prompt(
                platform,
                account,
                "手相",
                "掌纹 #科普",
                &[],
                Path::new("/v.mp4"),
                None,
                true,
            )
        };
        let k = post("kuaishou", "kuaishou:1");
        assert!(
            k.contains("kuaishou_publish") && k.contains("\"caption\": \"手相\\n掌纹 #科普\""),
            "{k}"
        );
        let t = post("toutiao", "toutiao:1");
        assert!(
            t.contains("toutiao_publish_video")
                && t.contains("\"title\": \"手相\"")
                && !t.contains("掌纹"),
            "{t}"
        );
        let w = post("weibo", "weibo:1");
        assert!(
            w.contains("weibo_publish_video")
                && w.contains("\"text\": \"手相\\n掌纹 #科普\"")
                && w.contains("\"visibility\": \"public\""),
            "{w}"
        );
    }

    #[test]
    fn youtube_has_its_own_rules_and_tags() {
        assert_eq!(platform_of("youtube:UCabc"), "youtube");
        assert_eq!(label("youtube"), "YouTube");
        assert!(check_draft_for("youtube", &"a".repeat(100), &"a".repeat(5000)).is_ok());
        assert!(check_draft_for("youtube", &"a".repeat(101), "d").is_err());
        assert!(check_draft_for("youtube", "title", &"a".repeat(5001)).is_err());
        assert!(check_draft_for("youtube", " ", "d").is_err());
        assert!(check_draft_for("youtube", "a <b>", "d").is_err());
        assert!(check_draft_for("youtube", "t", "a > b").is_err());
        let d = draft_prompt("youtube", "手相", "brief", &[]);
        assert!(
            d.contains("YouTube")
                && d.contains("100")
                && d.contains("500")
                && d.contains("语言")
                && d.contains("\"tags\"")
                && !d.contains("小红书"),
            "{d}"
        );
        let m = markers("@@draft {\"title\":\"Palm reading\",\"desc\":\"Lines\\n\\n#palm\",\"tags\":[\"#palm\",\" palm reading \",\"palm\"]}");
        assert_eq!(
            m.draft,
            Some((
                "Palm reading".to_string(),
                "Lines\n\n#palm".to_string(),
                vec!["palm".to_string(), "palm reading".to_string()]
            ))
        );
        // YouTube's count: 4 + (12 + 2 quotes) + 1 comma.
        let tags = vec!["palm".to_string(), "palm reading".to_string()];
        assert_eq!(youtube_tags_len(&tags), 19);
        assert_eq!(youtube_tags_len(&[]), 0);
        assert!(check_youtube_tags(&tags).is_ok());
        assert!(check_youtube_tags(&[]).is_ok());
        assert!(check_youtube_tags(&["a,b".to_string()]).is_err());
        assert!(check_youtube_tags(&["a<b".to_string()]).is_err());
        // 50 tags of 9 characters: 450 + 49 commas = 499; 500 is still fine, 501 not.
        let mut many = vec!["abcdefghi".to_string(); 50];
        assert_eq!(youtube_tags_len(&many), 499);
        many[0].push('j');
        assert!(check_youtube_tags(&many).is_ok());
        many[1].push('j');
        assert!(check_youtube_tags(&many).is_err());
        let p = publish_prompt(
            "youtube",
            "youtube:UCabc",
            "Palm reading",
            "Lines",
            &tags,
            Path::new("/v.mp4"),
            Some(Path::new("/v/cover_16x9.png")),
            POST_PUBLIC,
        );
        assert!(
            p.contains("youtube_publish") && p.contains("YouTube"),
            "{p}"
        );
        assert!(p.contains("\"visibility\": \"public\""), "{p}");
        assert!(p.contains("\"palm\",\n    \"palm reading\""), "{p}");
        assert!(p.contains("\"accountId\": \"youtube:UCabc\""), "{p}");
        assert!(p.contains("\"cover\": \"/v/cover_16x9.png\""), "{p}");
        assert!(!p.contains("\"tid\""), "{p}");
    }

    #[test]
    fn check_draft_limits() {
        assert!(check_draft(&"字".repeat(20), "正文").is_ok());
        assert_eq!(
            check_draft(&"字".repeat(21), "正文").unwrap_err(),
            "标题要 1–20 个字"
        );
        assert!(check_draft("  ", "正文").is_err());
        assert_eq!(
            check_draft("标题", &"字".repeat(1001)).unwrap_err(),
            "正文太长了（最多 1000 字）"
        );
    }

    #[test]
    fn youtube_thumbnail_is_a_16x9_cover_under_2_mb() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path();
        png(&dir.join("builds/v001/cover_3x4.png"), 1080, 1440);
        png(&dir.join("builds/v001/a_cover_16x9.png"), 1280, 720);
        png(&dir.join("builds/v001/cover_16x9.png"), 1920, 1080);
        let images = |names: &[&str]| -> Vec<String> {
            names.iter().map(|n| format!("builds/v001/{n}")).collect()
        };
        assert_eq!(
            cover_16x9(
                dir,
                &images(&["cover_3x4.png", "a_cover_16x9.png", "cover_16x9.png"])
            ),
            Some(dir.join("builds/v001/cover_16x9.png"))
        );
        assert_eq!(cover_16x9(dir, &images(&["cover_3x4.png"])), None);
        let big = dir.join("builds/v001/cover_16x9.png");
        let mut bytes = fs::read(&big).unwrap();
        bytes.resize(2 * 1024 * 1024 + 1, 0);
        fs::write(&big, bytes).unwrap();
        assert_eq!(cover_16x9(dir, &images(&["cover_16x9.png"])), None);
    }

    #[test]
    fn cover_skips_non_3x4() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path();
        png(&dir.join("builds/v001/cover_9x16.png"), 1080, 1920);
        png(&dir.join("builds/v001/a_cover_3x4.png"), 1080, 1440);
        png(&dir.join("builds/v001/cover_3x4.png"), 1080, 1440);
        fs::write(dir.join("builds/v001/cover.jpg"), b"jpeg").unwrap();
        let images = |names: &[&str]| -> Vec<String> {
            names.iter().map(|n| format!("builds/v001/{n}")).collect()
        };
        let all = images(&[
            "cover_9x16.png",
            "a_cover_3x4.png",
            "cover_3x4.png",
            "cover.jpg",
        ]);
        assert_eq!(
            cover_3x4(dir, &all),
            Some(dir.join("builds/v001/cover_3x4.png"))
        );
        assert_eq!(
            cover_3x4(dir, &images(&["cover_9x16.png", "a_cover_3x4.png"])),
            Some(dir.join("builds/v001/a_cover_3x4.png"))
        );
        assert_eq!(
            cover_3x4(dir, &images(&["cover_9x16.png", "cover.jpg"])),
            None
        );
    }

    #[test]
    fn public_posts_say_so() {
        let p = publish_prompt(
            "xiaohongshu",
            "xiaohongshu:a",
            "t",
            "d",
            &[],
            Path::new("/v.mp4"),
            None,
            true,
        );
        assert!(p.contains("\"private\": false"), "{p}");
    }
}
