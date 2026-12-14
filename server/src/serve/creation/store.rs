//! Per-project run history on disk: `<config_dir>/creation/<name>.json`.

use super::model::{PubStatus, Publication, Run, RunStatus};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::PathBuf;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    /// bp's conversation for this project, resumed every turn.
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub runs: Vec<Run>,
    #[serde(default)]
    pub final_version: Option<String>,
    /// The model it was made on (`[creation] models`); None: the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default)]
    pub publications: Vec<Publication>,
    /// What the project belongs to, e.g. the 运营 topic that made it (its
    /// product name): the creation list groups projects by it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn open(dir: PathBuf) -> Self {
        Store { dir }
    }

    /// The default location: `<config_dir>/creation`.
    pub fn default_dir() -> Option<PathBuf> {
        crate::config::config_dir().map(|d| d.join("creation"))
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{name}.json"))
    }

    pub fn load(&self, name: &str) -> ProjectRecord {
        fs::read_to_string(self.file(name))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    /// Written to a temp file and renamed, so a crash never leaves half a record.
    pub fn save(&self, name: &str, rec: &ProjectRecord) -> io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(format!(".{name}.json.tmp"));
        fs::write(&tmp, serde_json::to_vec_pretty(rec)?)?;
        fs::rename(tmp, self.file(name))
    }

    pub fn forget(&self, name: &str) {
        let _ = fs::remove_file(self.file(name));
    }

    /// Every record on disk, by project name.
    pub fn names(&self) -> Vec<String> {
        fs::read_dir(&self.dir)
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| e.file_name().into_string().ok())
                    .filter(|n| !n.starts_with('.'))
                    .filter_map(|n| n.strip_suffix(".json").map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn dir(&self) -> &std::path::Path {
        &self.dir
    }

    pub fn uploads_dir(&self) -> PathBuf {
        self.dir.join("uploads")
    }
}

/// A turn that was running when amux went down did not finish: say so and
/// let the phone retry it. A post cut short may still have gone out, so it
/// is never retryable, only checkable. Returns whether anything changed.
pub fn recover_after_restart(rec: &mut ProjectRecord) -> bool {
    let mut changed = false;
    for run in rec.runs.iter_mut().filter(|r| r.status.is_active()) {
        run.status = RunStatus::Interrupted;
        run.error = Some("服务重启了，这一轮没做完".into());
        run.retryable = true;
        run.ended_at = Some(crate::serve::server::now_iso());
        changed = true;
    }
    for p in rec.publications.iter_mut().filter(|p| p.status.is_active()) {
        p.pgid = None;
        let (status, error) = match p.status {
            PubStatus::Drafting => (PubStatus::DraftFailed, "起草被打断了，重新生成"),
            _ => (PubStatus::Unknown, "发布中途断了，不确定发没发出去"),
        };
        p.status = status;
        p.error = Some(error.into());
        changed = true;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::creation::model::{
        PubEntry, PubStatus, Publication, Run, RunKind, RunStatus,
    };

    #[test]
    fn roundtrip_record() {
        let t = tempfile::tempdir().unwrap();
        let store = Store::open(t.path().to_path_buf());
        assert_eq!(store.load("x"), ProjectRecord::default());
        let mut rec = ProjectRecord::default();
        rec.session = Some("s1".into());
        rec.final_version = Some("v002".into());
        rec.runs.push(Run::new(
            "r1".into(),
            RunKind::Create,
            "做一个".into(),
            vec![],
        ));
        store.save("x", &rec).unwrap();
        assert_eq!(store.load("x"), rec);
        store.forget("x");
        assert_eq!(store.load("x"), ProjectRecord::default());
        assert!(store.uploads_dir().starts_with(t.path()));
    }

    #[test]
    fn restart_marks_running_as_interrupted() {
        let mut rec = ProjectRecord::default();
        let mut working = Run::new("r1".into(), RunKind::Feedback, "a".into(), vec![]);
        working.status = RunStatus::Working;
        let mut done = Run::new("r0".into(), RunKind::Feedback, "b".into(), vec![]);
        done.status = RunStatus::Done;
        rec.runs = vec![done, working];
        assert!(recover_after_restart(&mut rec));
        assert_eq!(rec.runs[0].status, RunStatus::Done);
        let r = &rec.runs[1];
        assert_eq!(r.status, RunStatus::Interrupted);
        assert!(r.retryable);
        assert_eq!(r.error.as_deref(), Some("服务重启了，这一轮没做完"));
        assert!(r.ended_at.is_some());
        assert!(!recover_after_restart(&mut rec));
    }

    fn publication(id: &str, status: PubStatus) -> Publication {
        let mut p = Publication::new(
            id.into(),
            "v001".into(),
            "xiaohongshu:a".into(),
            "全占".into(),
        );
        p.status = status;
        p
    }

    #[test]
    fn old_records_load_without_publications() {
        let rec: ProjectRecord = serde_json::from_str(r#"{"runs":[]}"#).unwrap();
        assert!(rec.publications.is_empty());
    }

    #[test]
    fn restart_turns_publishing_into_unknown() {
        let mut rec = ProjectRecord::default();
        rec.publications = vec![
            publication("p1", PubStatus::Drafting),
            publication("p2", PubStatus::Publishing),
            publication("p3", PubStatus::Published),
        ];
        assert!(recover_after_restart(&mut rec));
        let s: Vec<PubStatus> = rec.publications.iter().map(|p| p.status).collect();
        assert_eq!(
            s,
            [
                PubStatus::DraftFailed,
                PubStatus::Unknown,
                PubStatus::Published
            ]
        );
        assert!(rec.publications[1]
            .error
            .as_deref()
            .unwrap()
            .contains("不确定"));
        assert!(!recover_after_restart(&mut rec));
    }

    #[test]
    fn publication_api_json_hides_pgid() {
        let mut p = publication("p1", PubStatus::Publishing);
        p.pgid = Some(42);
        let v = p.api_json();
        assert!(v.get("pgid").is_none());
        assert_eq!(v["status"], "publishing");
        assert_eq!(v["accountId"], "xiaohongshu:a");
        assert_eq!(
            serde_json::to_value(PubStatus::DraftFailed).unwrap(),
            "draftfailed"
        );
    }

    #[test]
    fn old_publications_load_without_entries() {
        let rec: ProjectRecord = serde_json::from_str(
            r#"{"publications":[{"id":"p","version":"v001","platform":"xiaohongshu","accountId":"a","nickname":"n","status":"drafted","createdAt":"t"}]}"#,
        )
        .unwrap();
        assert!(rec.publications[0].entries.is_empty());
        assert!(rec.publications[0].stage.is_none());
    }

    #[test]
    fn publication_api_json_carries_entries() {
        let mut p = publication("p1", PubStatus::Drafted);
        p.entries.push(PubEntry::request("发到小红书"));
        p.entries.push(PubEntry::draft("标题", "正文"));
        let v = p.api_json();
        assert_eq!(v["entries"][0]["kind"], "request");
        assert_eq!(v["entries"][0]["text"], "发到小红书");
        assert_eq!(v["entries"][1]["kind"], "draft");
        assert_eq!(v["entries"][1]["title"], "标题");
        assert!(v["entries"][1]["at"].as_str().is_some());
    }
}
