//! A creation turn ("run") and what the phone quotes into it.
//!
//! The same structs are the store's on-disk shape and, through
//! [`Run::api_json`], what the phone sees; the server-only fields are removed
//! there, never by serde, so the store keeps them.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunKind {
    Create,
    Feedback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Starting,
    Acking,
    Working,
    Done,
    Replied,
    Interrupting,
    Superseded,
    Failed,
    Interrupted,
}

impl RunStatus {
    /// A bp process is (or is about to be) running for this turn.
    pub fn is_active(self) -> bool {
        matches!(
            self,
            RunStatus::Starting | RunStatus::Acking | RunStatus::Working | RunStatus::Interrupting
        )
    }
}

/// Old records predate explicit attribution. Only those need template matching.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunOrigin {
    #[default]
    Legacy,
    Request,
    Rebuild,
    Lengthen,
    PictureFix,
}

/// A piece of the project the user pointed at. `image` is the inline frame
/// grab the phone posts; the server swaps it for `image_path` on arrival.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub kind: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t0: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t1: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub kind: RunKind,
    #[serde(default)]
    pub origin: RunOrigin,
    /// Original request, including any automatic instructions needed on retry.
    pub text: String,
    #[serde(default)]
    pub quotes: Vec<Quote>,
    #[serde(default)]
    pub merged_from: Vec<String>,
    pub status: RunStatus,
    #[serde(default)]
    pub ack: String,
    #[serde(default)]
    pub stage: Option<String>,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub eta_seconds: Option<u64>,
    #[serde(default)]
    pub changes: Vec<String>,
    #[serde(default)]
    pub reply: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub duration_delta: Option<f64>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub retryable: bool,
    pub started_at: String,
    #[serde(default)]
    pub ended_at: Option<String>,
    // ---- server only (stripped by api_json) ----
    #[serde(default)]
    pub prompt: String,
    /// Every request this turn carries out: its own text plus those of the
    /// turns it was merged from, oldest first.
    #[serde(default)]
    pub request_texts: Vec<String>,
    /// Latest finished version when the turn started.
    #[serde(default)]
    pub base_version: Option<String>,
    #[serde(default)]
    pub base_duration: Option<f64>,
    /// The bp process group while it runs, so a restarted amux can kill a
    /// bp the previous one left behind.
    #[serde(default)]
    pub pgid: Option<i32>,
}

const SERVER_ONLY: [&str; 6] = [
    "origin",
    "prompt",
    "requestTexts",
    "baseVersion",
    "baseDuration",
    "pgid",
];

impl Run {
    pub fn new(id: String, kind: RunKind, text: String, quotes: Vec<Quote>) -> Self {
        Run {
            id,
            kind,
            origin: RunOrigin::Request,
            request_texts: vec![text.clone()],
            text,
            quotes,
            merged_from: Vec::new(),
            status: RunStatus::Starting,
            ack: String::new(),
            stage: None,
            progress: 0.02,
            eta_seconds: None,
            changes: Vec::new(),
            reply: String::new(),
            version: None,
            duration_delta: None,
            error: None,
            retryable: false,
            started_at: crate::serve::server::now_iso(),
            ended_at: None,
            prompt: String::new(),
            base_version: None,
            base_duration: None,
            pgid: None,
        }
    }

    pub fn system_notice(&self) -> Option<&'static str> {
        let mut origin = self.origin;
        if origin == RunOrigin::Legacy && self.kind == RunKind::Feedback && self.quotes.is_empty() {
            let text = self.text.trim();
            if text.starts_with("上一轮你回复的时候构建还没跑完")
                && text.ends_with("不要放到后台。")
            {
                origin = RunOrigin::Rebuild;
            } else if text.starts_with("成片只有") && text.contains("。照 brief 的规格补")
                && text.ends_with("出了版本再回复。")
            {
                origin = RunOrigin::Lengthen;
            } else if text.starts_with("画面体检（bun tools/qc.mjs）没过")
                && text.ends_with("出了版本再回复。")
            {
                origin = RunOrigin::PictureFix;
            }
        }
        match origin {
            RunOrigin::Rebuild => Some("上一轮未出片，已自动重试"),
            RunOrigin::Lengthen => Some("成片时长不足，已自动补做"),
            RunOrigin::PictureFix => Some("画面检查未通过，已自动重试"),
            _ => None,
        }
    }

    /// The phone's view: no prompt, no inline images.
    pub fn api_json(&self) -> serde_json::Value {
        let mut v = serde_json::to_value(self).expect("run serializes");
        if let Some(o) = v.as_object_mut() {
            for k in SERVER_ONLY {
                o.remove(k);
            }
            if let Some(notice) = self.system_notice() {
                o.insert("systemNotice".into(), notice.into());
            }
            if let Some(qs) = o.get_mut("quotes").and_then(|q| q.as_array_mut()) {
                for q in qs {
                    if let Some(q) = q.as_object_mut() {
                        q.remove("image");
                    }
                }
            }
        }
        v
    }
}

/// Where a result is on its way to Xiaohongshu. Drafting and publishing
/// each run their own bp; the rest are resting states.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PubStatus {
    Drafting,
    Drafted,
    DraftFailed,
    Publishing,
    Published,
    Failed,
    /// bp went away mid-post and the note was not found: it may be out.
    Unknown,
}

impl PubStatus {
    pub fn is_active(self) -> bool {
        matches!(self, PubStatus::Drafting | PubStatus::Publishing)
    }
}

/// One turn of a publication's conversation, as the chat shows it: what the
/// user asked for (start, or how to change the copy), or a draft the AI wrote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubEntry {
    /// `request` or `draft`.
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub desc: String,
    /// A draft's tags, for platforms that take them apart (哔哩哔哩, YouTube).
    #[serde(default)]
    pub tags: Vec<String>,
    pub at: String,
}

impl PubEntry {
    pub fn request(text: &str) -> Self {
        PubEntry {
            kind: "request".into(),
            text: text.into(),
            title: String::new(),
            desc: String::new(),
            tags: Vec::new(),
            at: crate::serve::server::now_iso(),
        }
    }

    pub fn draft(title: &str, desc: &str) -> Self {
        PubEntry {
            kind: "draft".into(),
            text: String::new(),
            title: title.into(),
            desc: desc.into(),
            tags: Vec::new(),
            at: crate::serve::server::now_iso(),
        }
    }
}

/// One version sent (or on its way) to one account.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Publication {
    pub id: String,
    pub version: String,
    pub platform: String,
    pub account_id: String,
    pub nickname: String,
    pub status: PubStatus,
    /// The draft, then what the user confirmed.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub desc: String,
    /// The tags, kept apart from `desc`: only 哔哩哔哩 and YouTube have them (empty
    /// elsewhere).
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub note_id: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub publish_started_at: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    /// The conversation so far, oldest first.
    #[serde(default)]
    pub entries: Vec<PubEntry>,
    /// What a post is doing right now, while it runs.
    #[serde(default)]
    pub stage: Option<String>,
    /// A 运营 post (a day the user confirmed). Every post now goes out
    /// public either way: see `publish::POST_PUBLIC`.
    #[serde(default)]
    pub public: bool,
    /// Who sees the post: `"public"` for publications made since every post
    /// went out public. Older records have none, so clients keep their old
    /// rule for them (they went out 仅自己可见).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<String>,
    /// Server only: the running bp's process group.
    #[serde(default)]
    pub pgid: Option<i32>,
    /// The user pressed stop: the bp is being killed and settle records the
    /// draft or post as stopped.
    #[serde(default)]
    pub stopping: bool,
}

impl Publication {
    pub fn new(id: String, version: String, account_id: String, nickname: String) -> Self {
        Publication {
            id,
            version,
            platform: "xiaohongshu".into(),
            account_id,
            nickname,
            status: PubStatus::Drafting,
            title: String::new(),
            desc: String::new(),
            tags: Vec::new(),
            note_id: None,
            url: None,
            error: None,
            created_at: crate::serve::server::now_iso(),
            publish_started_at: None,
            published_at: None,
            entries: Vec::new(),
            stage: None,
            public: false,
            audience: Some(if crate::serve::creation::publish::POST_PUBLIC { "public" } else { "private" }.into()),
            pgid: None,
            stopping: false,
        }
    }

    pub fn api_json(&self) -> serde_json::Value {
        let mut v = serde_json::to_value(self).expect("publication serializes");
        if let Some(o) = v.as_object_mut() {
            o.remove("pgid");
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_activity() {
        for s in [
            RunStatus::Starting,
            RunStatus::Acking,
            RunStatus::Working,
            RunStatus::Interrupting,
        ] {
            assert!(s.is_active(), "{s:?}");
        }
        for s in [
            RunStatus::Done,
            RunStatus::Replied,
            RunStatus::Superseded,
            RunStatus::Failed,
            RunStatus::Interrupted,
        ] {
            assert!(!s.is_active(), "{s:?}");
        }
    }

    #[test]
    fn status_and_kind_serialize_lowercase() {
        assert_eq!(
            serde_json::to_value(RunStatus::Superseded).unwrap(),
            "superseded"
        );
        assert_eq!(serde_json::to_value(RunKind::Feedback).unwrap(), "feedback");
    }

    #[test]
    fn legacy_automatic_prompts_are_not_confused_with_new_user_requests() {
        let text = "上一轮你回复的时候构建还没跑完，它跟着这一轮一起被停掉了，没出版本。现在重新构建，在这一轮里等构建跑完、出了版本再回复，不要放到后台。";
        let user = Run::new("r".into(), RunKind::Feedback, text.into(), vec![]);
        assert!(user.system_notice().is_none());
        let mut legacy = serde_json::to_value(&user).unwrap();
        legacy.as_object_mut().unwrap().remove("origin");
        let run: Run = serde_json::from_value(legacy).unwrap();
        assert_eq!(run.api_json()["systemNotice"], "上一轮未出片，已自动重试");
        assert_eq!(run.text, text);
    }

    #[test]
    fn prompt_not_serialized_to_api() {
        let mut run = Run::new("r1".into(), RunKind::Feedback, "改快一点".into(), vec![]);
        run.prompt = "secret prompt".into();
        run.request_texts = vec!["改快一点".into()];
        let api = run.api_json();
        for k in ["prompt", "requestTexts", "baseVersion", "baseDuration"] {
            assert!(api.get(k).is_none(), "{k} leaked");
        }
        assert_eq!(api["text"], "改快一点");
        assert_eq!(api["status"], "starting");
        assert!(api.get("startedAt").is_some());
        // ...but the store keeps it.
        let stored = serde_json::to_value(&run).unwrap();
        assert_eq!(stored["prompt"], "secret prompt");
    }

    #[test]
    fn quote_api_drops_inline_image() {
        let q = Quote {
            kind: "frame".into(),
            version: "v011".into(),
            label: "成片 7.2s".into(),
            at: Some(7.2),
            image: Some("data:image/jpeg;base64,xx".into()),
            image_path: Some("/tmp/a.jpg".into()),
            ..Default::default()
        };
        let mut run = Run::new("r".into(), RunKind::Feedback, "t".into(), vec![q]);
        run.prompt = String::new();
        let api = run.api_json();
        assert!(api["quotes"][0].get("image").is_none());
        assert_eq!(api["quotes"][0]["at"], 7.2);
    }
}

#[cfg(test)]
mod audience_tests {
    use super::Publication;

    #[test]
    fn new_publications_say_public_and_old_records_say_nothing() {
        let p = Publication::new("p".into(), "v001".into(), "xiaohongshu:1".into(), "全占".into());
        assert_eq!(p.api_json()["audience"], "public");
        let old: Publication = serde_json::from_value(serde_json::json!({
            "id": "o", "version": "v001", "platform": "douyin", "accountId": "douyin:1", "nickname": "全占",
            "status": "published", "title": "t", "desc": "d", "createdAt": "2026-11-01T00:00:00Z"
        }))
        .unwrap();
        assert_eq!(old.audience, None);
        assert!(old.api_json().get("audience").is_none());
    }
}
