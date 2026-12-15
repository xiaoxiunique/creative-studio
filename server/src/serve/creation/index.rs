//! Read-only view of the video repo: projects, their versions and assets.
//!
//! Every path handed out is relative to the project directory (so
//! `builds/v003/out.mp4`), which is what `/api/creation/media/{name}/…` takes.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Tiers in the order cr lists them.
pub const TIERS: [&str; 3] = ["pipeline", "production", "demo"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectRef {
    pub name: String,
    pub tier: String,
    pub dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentInfo {
    pub id: String,
    pub t0: f64,
    pub dur: f64,
    pub change: String,
    pub file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub version: String,
    pub created: String,
    pub note: String,
    pub duration: Option<f64>,
    /// Built with `--draft` (faster, a little rougher); a version to post is not.
    pub draft: bool,
    pub outputs: Vec<String>,
    pub images: Vec<String>,
    pub docs: Vec<String>,
    pub segments: Vec<SegmentInfo>,
    /// Filled by the caller from the run store; the repo has no such notion.
    pub r#final: bool,
}

fn is_dir(p: &Path) -> bool {
    p.is_dir()
}

pub fn list_projects(root: &Path) -> Vec<ProjectRef> {
    let mut out = Vec::new();
    for tier in TIERS {
        let Ok(entries) = fs::read_dir(root.join("projects").join(tier)) else {
            continue;
        };
        let mut names: Vec<String> = entries
            .flatten()
            .filter(|e| is_dir(&e.path()))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| !n.starts_with('.'))
            .collect();
        names.sort();
        out.extend(names.into_iter().map(|name| ProjectRef {
            dir: root.join("projects").join(tier).join(&name),
            tier: tier.to_string(),
            name,
        }));
    }
    out
}

pub fn find_project(root: &Path, name: &str) -> Option<ProjectRef> {
    list_projects(root).into_iter().find(|p| p.name == name)
}

/// The brief's first `# ` heading, else the project name.
pub fn title(dir: &Path) -> String {
    fs::read_to_string(dir.join("brief.md"))
        .ok()
        .and_then(|b| {
            b.lines()
                .find_map(|l| l.strip_prefix("# ").map(|t| t.trim().to_string()))
        })
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| {
            dir.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        })
}

fn is_version_name(n: &str) -> bool {
    n.len() >= 4 && n.starts_with('v') && n[1..].bytes().all(|b| b.is_ascii_digit())
}

/// Versions that finished building (they have a `manifest.json`), oldest first.
pub fn versions(dir: &Path) -> Vec<VersionInfo> {
    finished_versions(dir).collect()
}

/// Look only as far back as the latest finished version when polling plans.
pub fn latest_version_name(dir: &Path) -> Option<String> {
    finished_versions(dir).next_back().map(|v| v.version)
}

fn finished_versions(dir: &Path) -> impl DoubleEndedIterator<Item = VersionInfo> {
    let builds = dir.join("builds");
    let mut names: Vec<String> = fs::read_dir(&builds)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_version_name(n))
        .collect();
    names.sort_by_key(|n| n[1..].parse::<u64>().unwrap_or(0));
    names
        .into_iter()
        .filter_map(move |v| read_version(&builds.join(&v), &v))
}

fn read_version(vd: &Path, v: &str) -> Option<VersionInfo> {
    let m: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(vd.join("manifest.json")).ok()?).ok()?;
    let prefix = |f: &str| format!("builds/{v}/{f}");
    let mut files: Vec<String> = fs::read_dir(vd)
        .ok()?
        .flatten()
        .filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    files.sort();
    let with_ext = |exts: &[&str]| -> Vec<String> {
        files
            .iter()
            .filter(|f| {
                let lower = f.to_lowercase();
                exts.iter().any(|e| lower.ends_with(e))
            })
            .map(|f| prefix(f))
            .collect()
    };
    let str_of = |k: &str| m.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let segments = m
        .get("segments")
        .and_then(|s| s.as_array())
        .map(|segs| {
            segs.iter()
                .map(|s| {
                    let file = s
                        .get("file")
                        .and_then(|f| f.as_str())
                        .or_else(|| {
                            s.get("files")
                                .and_then(|f| f.as_object())
                                .and_then(|o| o.values().find_map(|x| x.as_str()))
                        })
                        .map(prefix);
                    SegmentInfo {
                        id: s
                            .get("id")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string(),
                        t0: s.get("t0").and_then(|x| x.as_f64()).unwrap_or(0.0),
                        dur: s.get("dur").and_then(|x| x.as_f64()).unwrap_or(0.0),
                        change: s
                            .get("change")
                            .and_then(|x| x.as_str())
                            .unwrap_or("same")
                            .to_string(),
                        file,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    Some(VersionInfo {
        version: v.to_string(),
        created: str_of("created"),
        note: str_of("note"),
        duration: m.get("duration").and_then(|x| x.as_f64()),
        draft: m.get("draft").and_then(|x| x.as_bool()).unwrap_or(false),
        outputs: with_ext(&[".mp4"]),
        images: with_ext(&[".png", ".jpg", ".jpeg"]),
        docs: with_ext(&[".md"]),
        segments,
        r#final: false,
    })
}

/// `"video"` when the latest version has an mp4 (or there is none yet), else `"image"`.
pub fn kind(latest: Option<&VersionInfo>) -> &'static str {
    match latest {
        Some(v) if v.outputs.is_empty() => "image",
        _ => "video",
    }
}

/// A cover still if there is one, else the first image.
pub fn cover(v: &VersionInfo) -> Option<String> {
    v.images
        .iter()
        .find(|f| f.rsplit('/').next().is_some_and(|n| n.contains("cover")))
        .or_else(|| v.images.first())
        .cloned()
}

/// `p-YYYYMMDD-HHMM`, with `-2`, `-3`… when taken.
pub fn new_slug(now: chrono::DateTime<chrono::Local>, taken: &[String]) -> String {
    let base = format!("p-{}", now.format("%Y%m%d-%H%M"));
    if !taken.contains(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|s| !taken.contains(s))
        .expect("an unused suffix")
}

/// A new project's brief, shaped like the one cr writes, with the phone's
/// `## 规格` section when it sent one.
pub fn write_brief(dir: &Path, request: &str, spec: Option<&str>) -> io::Result<()> {
    let request = request.trim();
    let heading: String = request
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(24)
        .collect();
    let quoted: Vec<String> = request.lines().map(|l| format!("> {l}")).collect();
    fs::write(
        dir.join("brief.md"),
        format!(
            "# {heading}\n\n## 诉求\n\n{}\n\n{}## 关联项目\n\n（待补）\n",
            quoted.join("\n"),
            spec.map(|s| format!("{s}\n")).unwrap_or_default()
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project(root: &Path, tier: &str, name: &str) -> PathBuf {
        let dir = root.join("projects").join(tier).join(name);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn version(dir: &Path, v: &str, manifest: Option<&str>, files: &[&str]) {
        let vd = dir.join("builds").join(v);
        fs::create_dir_all(vd.join("segments")).unwrap();
        if let Some(m) = manifest {
            fs::write(vd.join("manifest.json"), m).unwrap();
        }
        for f in files {
            fs::write(vd.join(f), b"x").unwrap();
        }
    }

    #[test]
    fn versions_skip_dirs_without_manifest() {
        let t = tempfile::tempdir().unwrap();
        let dir = project(t.path(), "demo", "x");
        version(
            &dir,
            "v001",
            Some(r#"{"created":"c1","duration":3.0}"#),
            &["out.mp4"],
        );
        version(&dir, "v002", None, &["out.mp4"]);
        version(&dir, "v003", Some("{"), &[]);
        assert_eq!(latest_version_name(&dir).as_deref(), Some("v001"));
        let vs = versions(&dir);
        assert_eq!(
            vs.iter().map(|v| v.version.as_str()).collect::<Vec<_>>(),
            ["v001"]
        );
    }

    #[test]
    fn versions_parse_segments_and_outputs() {
        let t = tempfile::tempdir().unwrap();
        let dir = project(t.path(), "demo", "x");
        let m = r#"{"created":"2026-10-27 19:42:33","note":"n","duration":8.1,
            "segments":[{"id":"01_intro","t0":0,"dur":3.0,"change":"same","file":"segments/01_intro.mp4"},
                        {"id":"02_hook","t0":3.0,"dur":5.1,"change":"changed","files":{"9x16":"segments/9x16/02_hook.mp4"}}]}"#;
        version(
            &dir,
            "v001",
            Some(m),
            &[
                "out.mp4",
                "cover_a.png",
                "publish_xhs.md",
                "segments/01_intro.mp4",
            ],
        );
        let v = &versions(&dir)[0];
        assert_eq!(v.created, "2026-10-27 19:42:33");
        assert_eq!(v.duration, Some(8.1));
        assert_eq!(v.outputs, ["builds/v001/out.mp4"]);
        assert_eq!(v.images, ["builds/v001/cover_a.png"]);
        assert_eq!(v.docs, ["builds/v001/publish_xhs.md"]);
        assert_eq!(v.segments.len(), 2);
        assert_eq!(
            v.segments[0].file.as_deref(),
            Some("builds/v001/segments/01_intro.mp4")
        );
        assert_eq!(v.segments[1].t0, 3.0);
        assert_eq!(v.segments[1].change, "changed");
        assert_eq!(
            v.segments[1].file.as_deref(),
            Some("builds/v001/segments/9x16/02_hook.mp4")
        );
        assert_eq!(cover(v).as_deref(), Some("builds/v001/cover_a.png"));
    }

    #[test]
    fn kind_is_image_without_mp4() {
        let t = tempfile::tempdir().unwrap();
        let dir = project(t.path(), "demo", "x");
        version(&dir, "v001", Some("{}"), &["card_1.png"]);
        let vs = versions(&dir);
        assert_eq!(kind(vs.last()), "image");
        version(&dir, "v002", Some("{}"), &["out.mp4"]);
        let vs = versions(&dir);
        assert_eq!(kind(vs.last()), "video");
        assert_eq!(kind(None), "video");
    }

    #[test]
    fn title_from_brief_or_name() {
        let t = tempfile::tempdir().unwrap();
        let dir = project(t.path(), "pipeline", "named");
        assert_eq!(title(&dir), "named");
        fs::write(
            dir.join("brief.md"),
            "intro\n# 搬小书 · 宣传片\n\n## 诉求\n",
        )
        .unwrap();
        assert_eq!(title(&dir), "搬小书 · 宣传片");
    }

    #[test]
    fn list_and_find_projects() {
        let t = tempfile::tempdir().unwrap();
        project(t.path(), "demo", "a");
        project(t.path(), "production", "b");
        project(t.path(), "demo", ".hidden");
        fs::write(t.path().join("projects/demo/file.txt"), "x").unwrap();
        let names: Vec<_> = list_projects(t.path())
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, ["b", "a"]);
        let b = find_project(t.path(), "b").unwrap();
        assert_eq!(b.tier, "production");
        assert!(find_project(t.path(), "zzz").is_none());
    }

    #[test]
    fn new_slug_dedupes() {
        use chrono::TimeZone;
        let now = chrono::Local
            .with_ymd_and_hms(2026, 10, 28, 14, 32, 0)
            .unwrap();
        assert_eq!(new_slug(now, &[]), "p-20261028-1432");
        let taken = vec![
            "p-20261028-1432".to_string(),
            "p-20261028-1432-2".to_string(),
        ];
        assert_eq!(new_slug(now, &taken), "p-20261028-1432-3");
    }

    #[test]
    fn write_brief_truncates_title_and_quotes_request() {
        let t = tempfile::tempdir().unwrap();
        let request = "做一个三十秒的搬小书宣传片要轻快一点节奏快一点结尾放logo\n第二行";
        write_brief(t.path(), request, None).unwrap();
        let brief = fs::read_to_string(t.path().join("brief.md")).unwrap();
        let first = brief.lines().next().unwrap();
        assert_eq!(
            first,
            format!(
                "# {}",
                request
                    .lines()
                    .next()
                    .unwrap()
                    .chars()
                    .take(24)
                    .collect::<String>()
            )
        );
        assert!(brief.contains("## 诉求\n\n> 做一个三十秒"));
        assert!(brief.contains("\n> 第二行\n"));
        assert!(brief.ends_with("## 关联项目\n\n（待补）\n"));
    }
}
