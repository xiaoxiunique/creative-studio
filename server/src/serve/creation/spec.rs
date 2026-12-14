//! What the phone picks before saying what to make: style, ratio, voice.
//! The picks become the brief's `## 规格` section, which the create prompt
//! tells bp to follow. Styles come from `<root>/creation-styles.json`, each
//! naming a project whose look it is.

use super::index;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const STYLES_FILE: &str = "creation-styles.json";

/// `(id, W, H)`; the first is the default.
pub const RATIOS: [(&str, u32, u32); 3] = [
    ("3:4", 1080, 1440),
    ("9:16", 1080, 1920),
    ("16:9", 1920, 1080),
];

/// The voices the repo offers, each with what bp is told; the first is the
/// default. Kept in the repo so a new voice there needs no app or hub change.
pub const VOICES_FILE: &str = "creation-voices.json";

/// When the repo lists none: edge-tts needs no key.
const FALLBACK_VOICES: [(&str, &str, &str); 3] = [
    (
        "xiaoxiao",
        "晓晓（女）",
        "edge-tts 晓晓（女声），`voice: { voice: 'zh-CN-XiaoxiaoNeural', rate: '+10%' }`",
    ),
    (
        "yunxi",
        "云希（男）",
        "edge-tts 云希（男声），`voice: { voice: 'zh-CN-YunxiNeural', rate: '+8%' }`",
    ),
    (
        "none",
        "不要配音",
        "不要配音：片段里不写 voice 台词，只有配乐和音效，要说的话写在画面上",
    ),
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Voice {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    /// What bp is told; not for the phone.
    #[serde(skip_serializing)]
    pub spec: String,
}

/// The repo's voices, or the edge-tts fallback.
pub fn voices(root: &Path) -> Vec<Voice> {
    #[derive(Deserialize)]
    struct File {
        voices: Vec<Voice>,
    }
    let listed = fs::read_to_string(root.join(VOICES_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<File>(&t).ok())
        .map(|f| f.voices)
        .unwrap_or_default();
    if !listed.is_empty() {
        return listed;
    }
    FALLBACK_VOICES
        .iter()
        .map(|(id, title, spec)| Voice {
            id: id.to_string(),
            title: title.to_string(),
            summary: String::new(),
            spec: spec.to_string(),
        })
        .collect()
}

/// The phone's picks. Empty `style` (or `"free"`) means free rein.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Spec {
    #[serde(default)]
    pub style: String,
    #[serde(default)]
    pub ratio: String,
    #[serde(default)]
    pub voice: String,
}

#[derive(Debug, Clone, Deserialize)]
struct StyleEntry {
    id: String,
    title: String,
    #[serde(default)]
    summary: String,
    project: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub project: String,
    /// Relative to the project, for `/api/creation/media/{project}/…`.
    pub cover: Option<String>,
    /// The latest video, for a still when there is no cover.
    pub output: Option<String>,
    #[serde(skip)]
    path: String,
}

/// The listed styles whose project still exists, in file order.
pub fn styles(root: &Path) -> Vec<Style> {
    #[derive(Deserialize)]
    struct File {
        styles: Vec<StyleEntry>,
    }
    let Some(file) = fs::read_to_string(root.join(STYLES_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<File>(&t).ok())
    else {
        return Vec::new();
    };
    file.styles
        .into_iter()
        .filter_map(|s| {
            let p = index::find_project(root, &s.project)?;
            let latest = index::versions(&p.dir).pop();
            let cover = latest.as_ref().and_then(index::cover);
            let output = latest.and_then(|v| v.outputs.first().cloned());
            let path = p
                .dir
                .strip_prefix(root)
                .unwrap_or(&p.dir)
                .display()
                .to_string();
            Some(Style {
                id: s.id,
                title: s.title,
                summary: s.summary,
                project: s.project,
                cover,
                output,
                path,
            })
        })
        .collect()
}

/// The brief's `## 规格` section for these picks; an unknown pick is an error.
pub fn section(root: &Path, spec: &Spec) -> Result<String, String> {
    let ratio = if spec.ratio.is_empty() {
        RATIOS[0].0
    } else {
        spec.ratio.as_str()
    };
    let (_, w, h) = RATIOS
        .iter()
        .find(|r| r.0 == ratio)
        .ok_or_else(|| format!("不支持的比例：{ratio}"))?;
    let listed = voices(root);
    let voice = if spec.voice.is_empty() {
        listed.first()
    } else {
        listed.iter().find(|v| v.id == spec.voice)
    }
    .map(|v| v.spec.clone())
    .ok_or_else(|| format!("不支持的配音：{}", spec.voice))?;
    let style = match spec.style.as_str() {
        "" | "free" => "自由发挥。不要沿用仓库里任何已有项目的版式、配色和 shared/ 代码，从这次的内容出发重新设计；lib/ 和 kits/ 里的通用工具（机身、字体、音效）可以用。在回复里用一句话说你定了什么风格、为什么。".to_string(),
        id => {
            let s = styles(root)
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("没有这个风格：{id}"))?;
            format!(
                "{}。参考 `{}` 的 brief「风格」一节和它的 shared/，只借视觉风格（配色、字体、质感、动效手感），内容、结构和分镜按这次的需求来，不要照搬它的版式。",
                s.title, s.path
            )
        }
    };
    Ok(format!(
        "## 规格（新建时在 App 里选的，必须照做）\n\n- 比例：{ratio}（{w} × {h}）\n- 配音：{voice}\n- 风格：{style}\n"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("projects/pipeline/roadmap");
        fs::create_dir_all(p.join("builds/v001")).unwrap();
        fs::write(p.join("builds/v001/manifest.json"), "{}").unwrap();
        fs::write(p.join("builds/v001/cover_3x4.png"), b"x").unwrap();
        fs::write(p.join("builds/v001/roadmap.mp4"), b"x").unwrap();
        fs::write(
            t.path().join(STYLES_FILE),
            r#"{"styles":[
                {"id":"roadmap","title":"苹果官网 · 路线图","summary":"浅灰白底","project":"roadmap"},
                {"id":"gone","title":"没了","project":"missing"}
            ]}"#,
        )
        .unwrap();
        t
    }

    #[test]
    fn styles_skip_missing_projects_and_carry_covers() {
        let t = repo();
        let s = styles(t.path());
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].id, "roadmap");
        assert_eq!(s[0].cover.as_deref(), Some("builds/v001/cover_3x4.png"));
        assert_eq!(s[0].output.as_deref(), Some("builds/v001/roadmap.mp4"));
    }

    #[test]
    fn no_styles_file_is_empty() {
        let t = tempfile::tempdir().unwrap();
        assert!(styles(t.path()).is_empty());
    }

    fn with_voices(t: &tempfile::TempDir) {
        fs::write(
            t.path().join(VOICES_FILE),
            r#"{"voices":[
                {"id":"manbo","title":"曼波","summary":"Fish Audio","spec":"Fish 曼波，`engine: 'fish'`"},
                {"id":"none","title":"不要配音","spec":"不要配音"}
            ]}"#,
        )
        .unwrap();
    }

    #[test]
    fn voices_come_from_the_repo_and_the_first_is_the_default() {
        let t = repo();
        with_voices(&t);
        let v = voices(t.path());
        assert_eq!(
            v.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(),
            ["manbo", "none"]
        );
        assert_eq!(v[0].title, "曼波");
        let s = section(t.path(), &Spec::default()).unwrap();
        assert!(s.contains("配音：Fish 曼波，`engine: 'fish'`"), "{s}");
        let picked = Spec {
            voice: "xiaoxiao".into(),
            ..Spec::default()
        };
        assert!(
            section(t.path(), &picked).is_err(),
            "only the listed voices"
        );
    }

    #[test]
    fn without_a_voices_file_edge_tts_and_none_remain() {
        let t = tempfile::tempdir().unwrap();
        let ids: Vec<String> = voices(t.path()).into_iter().map(|v| v.id).collect();
        assert_eq!(ids, ["xiaoxiao", "yunxi", "none"]);
    }

    #[test]
    fn defaults_are_3x4_xiaoxiao_free() {
        let t = repo();
        let s = section(t.path(), &Spec::default()).unwrap();
        assert!(s.starts_with("## 规格"));
        assert!(s.contains("比例：3:4（1080 × 1440）"), "{s}");
        assert!(s.contains("zh-CN-XiaoxiaoNeural"), "{s}");
        assert!(
            s.contains("风格：自由发挥。不要沿用仓库里任何已有项目"),
            "{s}"
        );
    }

    #[test]
    fn picked_style_points_at_its_project() {
        let t = repo();
        let spec = Spec {
            style: "roadmap".into(),
            ratio: "16:9".into(),
            voice: "yunxi".into(),
        };
        let s = section(t.path(), &spec).unwrap();
        assert!(s.contains("比例：16:9（1920 × 1080）"), "{s}");
        assert!(s.contains("zh-CN-YunxiNeural"), "{s}");
        assert!(
            s.contains("风格：苹果官网 · 路线图。参考 `projects/pipeline/roadmap`"),
            "{s}"
        );
        assert!(s.contains("不要照搬它的版式"), "{s}");
    }

    #[test]
    fn unknown_picks_are_errors() {
        let t = repo();
        let bad = |style: &str, ratio: &str, voice: &str| {
            section(
                t.path(),
                &Spec {
                    style: style.into(),
                    ratio: ratio.into(),
                    voice: voice.into(),
                },
            )
            .is_err()
        };
        assert!(bad("nope", "", ""));
        assert!(bad("", "1:1", ""));
        assert!(bad("", "", "robot"));
        assert!(bad("gone", "", ""));
    }
}
