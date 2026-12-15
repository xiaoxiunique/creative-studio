//! A plan's days: the agent's schedule turned into creation projects, the
//! user's confirmation, and the hourly tick that posts, collects and wakes.

use super::{
    load_plan, Item, ItemStatus, OpsMessage, PlanConfig, PlatformCopy, PlatformPost, Query,
};
use crate::serve::creation::index;
use crate::serve::creation::model::{RunKind, RunOrigin, RunStatus};
use crate::serve::creation::runner::CreationError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

/// One day as the agent writes it in `schedule.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    date: String,
    /// 1-based; older schedules have one a day.
    #[serde(default = "first_slot")]
    slot: u32,
    #[serde(default)]
    category: String,
    /// By platform; older schedules give one `title` and `desc` instead.
    #[serde(default)]
    copy: BTreeMap<String, PlatformCopy>,
    #[serde(default)]
    topic: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    title_why: String,
    #[serde(default)]
    desc: String,
    #[serde(default)]
    brief: String,
    #[serde(default)]
    queries: Vec<Query>,
}

fn first_slot() -> u32 {
    1
}

/// How far ahead the agent may schedule, in days.
const SCHEDULE_DAYS: i64 = 14;

/// `YYYY-MM-DD`, zero-padded, or None.
fn normal_date(s: &str) -> Option<String> {
    chrono::NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .ok()
        .map(|d| d.format("%Y-%m-%d").to_string())
}

/// `date` moved by `days`.
fn shift(date: &str, days: i64) -> String {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|d| {
            (d + chrono::Duration::days(days))
                .format("%Y-%m-%d")
                .to_string()
        })
        .unwrap_or_else(|_| date.to_string())
}

pub(crate) fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// How long one video may take before it is stopped and the queue moves
/// on: a 20-minute video with its footage takes well over an hour.
#[cfg(not(test))]
const VIDEO_LIMIT: Duration = Duration::from_secs(4 * 60 * 60);
#[cfg(test)]
const VIDEO_LIMIT: Duration = Duration::from_secs(10);

/// How an item's error starts when its final build failed; one built again
/// by hand since is picked up by `recover_rebuilt`.
const FINAL_FAILED: &str = "正式版没出来：";

/// Free space, in GB, on the disk holding `path`.
pub(crate) fn free_gb(path: &std::path::Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    Some(st.f_bavail as u64 * st.f_frsize as u64 / 1_000_000_000)
}

impl super::Ops {
    /// After every agent run: send the comment replies it wrote, pick up
    /// what it scheduled, and make it.
    pub(crate) fn after_agent(&self, name: &str) {
        self.start_replying(name);
        if self
            .sync_schedule_at(name, chrono::Local::now().naive_local())
            .is_ok()
        {
            self.start_generating();
        }
    }

    pub fn generating(&self) -> bool {
        self.inner
            .generating
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    #[cfg(test)]
    pub fn hot_generating(&self) -> bool {
        self.inner
            .hot_generating
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Read the agent's `schedule.json` into the plan's days: new dates
    /// after `today` are added, ones not yet confirmed are updated, the rest
    /// are left alone. Returns how many future days it lists.
    #[cfg(test)]
    pub fn sync_schedule(&self, name: &str, today: &str) -> Result<usize, String> {
        self.sync(name, today, None)
    }

    /// `sync_schedule` at `now`: today's slots still to come are taken too
    /// (asked for today's videos, the agent schedules the rest of today).
    pub fn sync_schedule_at(
        &self,
        name: &str,
        now: chrono::NaiveDateTime,
    ) -> Result<usize, String> {
        self.sync(name, &now.format("%Y-%m-%d").to_string(), Some(now))
    }

    fn sync(
        &self,
        name: &str,
        today: &str,
        now: Option<chrono::NaiveDateTime>,
    ) -> Result<usize, String> {
        let file = self
            .root()
            .join("operations")
            .join(name)
            .join("schedule.json");
        let text = std::fs::read_to_string(&file).unwrap_or_else(|_| "[]".into());
        let entries: Vec<Entry> = match serde_json::from_str(&text) {
            Ok(e) => e,
            Err(e) => {
                let msg = format!("schedule.json 读不了：{e}");
                self.with_state(name, |st| {
                    st.messages.push(OpsMessage {
                        role: "agent".into(),
                        text: msg.clone(),
                        at: crate::serve::server::now_iso(),
                        status: Some("failed".into()),
                    })
                });
                return Err(msg);
            }
        };
        let plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        let platforms: Vec<String> = plan.accounts().into_iter().map(|a| a.platform).collect();
        let slots = plan.slots_or_post_at();
        let per_day = plan.videos_a_day();
        let horizon = shift(today, SCHEDULE_DAYS.max(plan.plan_ahead as i64));
        let mut future: Vec<Entry> = entries
            .into_iter()
            .filter_map(|mut e| {
                // `2026-11-5` and `2026-11-05` are one day.
                e.date = normal_date(&e.date)?;
                let later_today = e.date == today
                    && now.is_some_and(|n| {
                        chrono::NaiveDateTime::parse_from_str(
                            &planned_time(&slots, &e.date, e.slot),
                            TIME,
                        )
                        .is_ok_and(|t| t > n)
                    });
                ((e.date.as_str() > today || later_today)
                    && e.date <= horizon
                    && (1..=per_day).contains(&e.slot))
                .then_some(e)
            })
            .collect();
        future.sort_by(|a, b| (&a.date, a.slot).cmp(&(&b.date, b.slot)));
        future.dedup_by(|a, b| a.date == b.date && a.slot == b.slot);
        let n = future.len();
        self.with_state(name, |st| {
            // An item the agent took out again goes, while nothing was made for it.
            let wanted: std::collections::HashSet<String> = future
                .iter()
                .map(|e| format!("{}#{}", e.date, e.slot))
                .collect();
            // Today's are never dropped: the next schedule may list only tomorrow.
            st.items.retain(|id, d| {
                !(d.date.as_str() > today
                    && d.status == ItemStatus::Planned
                    && d.project.is_none()
                    && !wanted.contains(id))
            });
            // Times already spoken for, so a new item never lands on one.
            let mut taken: Vec<chrono::NaiveDateTime> = st
                .items
                .values()
                // Hot items live outside the slots: they push nothing away.
                .filter(|d| !d.is_hot())
                .filter(|d| !matches!(d.status, ItemStatus::Failed | ItemStatus::Skipped))
                .filter_map(|d| d.post_time())
                .collect();
            for mut e in future {
                if e.copy.is_empty() && (!e.title.is_empty() || !e.desc.is_empty()) {
                    if let Some(p) = platforms.first() {
                        e.copy.insert(
                            p.clone(),
                            PlatformCopy {
                                title: e.title.clone(),
                                desc: e.desc.clone(),
                            },
                        );
                    }
                }
                let id = format!("{}#{}", e.date, e.slot);
                let item = st.items.entry(id).or_insert_with(|| {
                    let mut it = Item::planned(&e.date, e.slot, &e.topic);
                    it.post_at = planned_time(&slots, &e.date, e.slot);
                    if let Some(t) = it.post_time() {
                        let near = taken
                            .iter()
                            .any(|x| (t - *x).num_minutes().abs() < CROWDED_MINUTES);
                        let t = if near {
                            super::slots::next_free(&slots, t, &taken)
                        } else {
                            t
                        };
                        it.post_at = t.format(TIME).to_string();
                        taken.push(t);
                    }
                    it
                });
                // Once its video is being made, the schedule no longer
                // changes it: a new title would go out on the old video.
                if item.status != ItemStatus::Planned {
                    continue;
                }
                item.topic = e.topic;
                item.category = e.category;
                item.copy = e.copy;
                item.title_why = e.title_why;
                item.queries = e.queries;
                if item.status == ItemStatus::Planned {
                    item.brief = e.brief;
                }
            }
        });
        Ok(n)
    }

    /// A day as it stands now: a confirmed one whose project has moved on
    /// to a newer version is back in review.
    pub fn effective_status(&self, day: &Item) -> ItemStatus {
        day.status_with(|| self.latest_version(day))
    }

    pub(crate) fn latest_version(&self, day: &Item) -> Option<String> {
        let p = index::find_project(self.root(), day.project.as_deref()?)?;
        index::latest_version_name(&p.dir)
    }

    /// Make the planned items' videos of every plan, one at a time, the one
    /// to go out first first. Stops while the user's own creation run is
    /// going or the disk is low; the next tick starts it again.
    pub fn start_generating(&self) {
        use std::sync::atomic::Ordering;
        if self.inner.generating.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        let workers = super::plans(self.root())
            .iter()
            .map(|p| p.parallel)
            .max()
            .unwrap_or(1)
            .max(1);
        tokio::spawn(async move {
            let mut pool = tokio::task::JoinSet::new();
            for _ in 0..workers {
                let me = me.clone();
                pool.spawn(async move {
                    let mut made: BTreeMap<String, u32> = BTreeMap::new();
                    while let Some((name, id)) = me.take_next(false) {
                        let key = format!("{name}#{id}");
                        if me.held(&name) {
                            me.lock_making().remove(&key);
                            break;
                        }
                        let r = me.make_video(&name, &id).await;
                        me.lock_making().remove(&key);
                        match r {
                            Some(true) => *made.entry(name).or_default() += 1,
                            Some(false) => {}
                            // The plan went away under it: look again.
                            None => continue,
                        }
                    }
                    made
                });
            }
            let mut made: BTreeMap<String, u32> = BTreeMap::new();
            while let Some(r) = pool.join_next().await {
                for (name, n) in r.unwrap_or_default() {
                    *made.entry(name).or_default() += n;
                }
            }
            me.inner.generating.store(false, Ordering::SeqCst);
            for (name, n) in made {
                if let Some(plan) = load_plan(me.root(), &name) {
                    me.mgr()
                        .notify(&plan.product, &format!("{n} 条视频做好了，待审核"), "");
                }
            }
        });
    }

    /// Make the hot items, one at a time, apart from the regular queue: a
    /// hot item does not wait for the regular videos nor for the user's own
    /// run, only for disk space.
    pub fn start_hot(&self) {
        use std::sync::atomic::Ordering;
        if self.inner.hot_generating.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            while let Some((name, id)) = me.take_next(true) {
                let key = format!("{name}#{id}");
                if me.disk_low(&name) {
                    me.lock_making().remove(&key);
                    break;
                }
                me.make_video(&name, &id).await;
                me.lock_making().remove(&key);
            }
            me.inner.hot_generating.store(false, Ordering::SeqCst);
        });
    }

    /// Whether the queue should wait: a creation run that is not one of the
    /// plans' items is going, or the disk has less free than `name` wants.
    fn held(&self, name: &str) -> bool {
        let ours: std::collections::HashSet<String> = super::plans(self.root())
            .iter()
            .flat_map(|p| {
                self.state(&p.name)
                    .items
                    .into_values()
                    .filter_map(|d| d.project)
            })
            .collect();
        if self
            .mgr()
            .active_projects()
            .iter()
            .any(|p| !ours.contains(p))
        {
            return true;
        }
        self.disk_low(name)
    }

    /// Whether `name`'s plan wants more free disk than there is (told once a day).
    fn disk_low(&self, name: &str) -> bool {
        let Some(plan) = load_plan(self.root(), name) else {
            return false;
        };
        let Some(free) = free_gb(self.root()) else {
            return false;
        };
        if free >= plan.disk_min_gb {
            return false;
        }
        let today = today();
        let first = self.with_state(name, |st| {
            let first = st.disk_warned.as_deref() != Some(today.as_str());
            st.disk_warned = Some(today.clone());
            first
        });
        if first {
            self.mgr().notify(
                &plan.product,
                &format!(
                    "磁盘只剩 {free} GB（不到 {} GB），先不做新视频，腾出空间后会接着做",
                    plan.disk_min_gb
                ),
                "",
            );
        }
        true
    }

    /// The planned item of any plan that goes out first, as (plan, id).
    /// Items left `Generating` by an amux restart are settled first.
    fn lock_making(&self) -> std::sync::MutexGuard<'_, std::collections::HashSet<String>> {
        self.inner.making.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The next item no worker has taken, taken for this one: hot items
    /// for the hot worker, the others for the regular queue.
    fn take_next(&self, hot: bool) -> Option<(String, String)> {
        let mut making = self.lock_making();
        let (name, id) = self.next_planned_except(&making, hot)?;
        making.insert(format!("{name}#{id}"));
        Some((name, id))
    }

    fn next_planned_except(
        &self,
        taken: &std::collections::HashSet<String>,
        hot: bool,
    ) -> Option<(String, String)> {
        let mut best: Option<(String, String, String)> = None;
        for plan in super::plans(self.root()) {
            let name = plan.name;
            self.settle_stale_except(&name, taken);
            for d in self.state(&name).items.values() {
                if d.status != ItemStatus::Planned
                    || d.is_hot() != hot
                    || taken.contains(&format!("{name}#{}", d.id))
                {
                    continue;
                }
                // Unscheduled times sort last.
                let key = if d.post_at.is_empty() {
                    format!("~{}", d.id)
                } else {
                    d.post_at.clone()
                };
                if best.as_ref().is_none_or(|(k, _, _)| key < *k) {
                    best = Some((key, name.clone(), d.id.clone()));
                }
            }
        }
        best.map(|(_, name, id)| (name, id))
    }

    /// Items left `Generating` with no run going go on to `Review` when a
    /// final version long enough came out, else back to `Planned`: the
    /// queue picks the project up again where it was left.
    #[cfg(test)]
    fn settle_stale(&self, name: &str) {
        let making = self.lock_making().clone();
        self.settle_stale_except(name, &making)
    }

    /// `settle_stale`, leaving alone the items a worker is still on (it may
    /// be between runs, checking the picture).
    fn settle_stale_except(&self, name: &str, taken: &std::collections::HashSet<String>) {
        let Some(plan) = load_plan(self.root(), name) else {
            return;
        };
        let stale: Vec<Item> = self
            .state(name)
            .items
            .values()
            .filter(|d| d.status == ItemStatus::Generating)
            .filter(|d| !taken.contains(&format!("{name}#{}", d.id)))
            .cloned()
            .collect();
        for d in stale {
            let running = d
                .project
                .as_deref()
                .is_some_and(|p| self.mgr().active_run(p).is_some());
            if !running {
                let latest = self.latest_version(&d);
                // The version being redone does not count as made.
                let made = latest.is_some()
                    && latest != d.redo_from
                    && !self.latest_is_draft(&d)
                    && self.too_short(&plan, &d).is_none();
                let status = if made {
                    ItemStatus::Review
                } else {
                    ItemStatus::Planned
                };
                self.with_state(name, |st| {
                    if let Some(day) = st.items.get_mut(&d.id) {
                        day.status = status;
                        if made {
                            day.redo_from = None;
                        }
                    }
                });
            }
        }
    }

    /// Failed items whose video came out since — a final build redone by
    /// hand, or a build that went on after its run gave up: nothing has
    /// gone out yet and the latest version is a final one of the right
    /// length, so they go on to `Review` like a video that came out.
    fn recover_rebuilt(&self, plan: &PlanConfig) {
        let failed: Vec<Item> = self
            .state(&plan.name)
            .items
            .values()
            .filter(|d| {
                // A hot item that failed or ran out of time stays failed.
                d.status == ItemStatus::Failed
                    && !d.is_hot()
                    && d.posts.values().all(|p| p.status == ItemStatus::Planned)
            })
            .cloned()
            .collect();
        for d in failed {
            let Some(project) = d.project.as_deref() else {
                continue;
            };
            if self.mgr().active_run(project).is_some() || building(project) {
                continue;
            }
            // A redo that made nothing still has only the video it was to replace.
            let latest = self.latest_version(&d);
            if latest.is_none()
                || latest == d.redo_from
                || self.latest_is_draft(&d)
                || self.too_short(plan, &d).is_some()
                // Copy that cannot go out would fail its confirm again; it
                // comes back once the copy is fixed.
                || check_copy(plan, &d.copy).is_err()
            {
                continue;
            }
            self.with_state(&plan.name, |st| {
                if let Some(day) = st.items.get_mut(&d.id) {
                    if day.status == ItemStatus::Failed {
                        day.status = ItemStatus::Review;
                        day.error = None;
                    }
                }
            });
        }
    }

    /// One day's video as a creation project; true when it came out.
    /// One day's video; `None` when its plan or day is gone.
    async fn make_video(&self, name: &str, date: &str) -> Option<bool> {
        let plan = load_plan(self.root(), name)?;
        let day = self.state(name).items.get(date).cloned()?;
        Some(self.make_video_for(name, date, &plan, day).await)
    }

    async fn make_video_for(&self, name: &str, date: &str, plan: &PlanConfig, day: Item) -> bool {
        let project = match day.project.clone() {
            Some(p) if index::find_project(self.root(), &p).is_some() => p,
            _ => match self.claim_project(name, &day.date, day.slot) {
                Ok(p) => p,
                Err(e) => return self.fail_day(name, date, &format!("建不了项目：{e}")),
            },
        };
        let Some(p) = index::find_project(self.root(), &project) else {
            return self.fail_day(name, date, "找不到项目目录");
        };
        let _ = self.mgr().add_tag(&project, &plan.product);
        // The plan decides what its videos are made on (checked when saved).
        let _ = self.mgr().set_model(&project, &plan.model);
        let request = video_request(plan, &day);
        if let Err(e) = index::write_brief(&p.dir, &request, Some(&video_spec(plan, &day))) {
            return self.fail_day(name, date, &format!("写不了 brief：{e}"));
        }
        self.with_state(name, |st| {
            if let Some(d) = st.items.get_mut(date) {
                d.project = Some(project.clone());
                d.status = ItemStatus::Generating;
                d.error = None;
            }
        });
        let day = Item {
            project: Some(project.clone()),
            ..day
        };
        let before = self.latest_version(&day);
        let before_all = before.clone();
        // A redo in a project that has a video: asked to create it again, the
        // agent sees it made already, so ask for a new version of it instead.
        let (kind, request) = match (&day.redo_from, &before) {
            (Some(_), Some(v)) => (RunKind::Feedback, redo_request(&day, v)),
            _ => (RunKind::Create, request),
        };
        if let Err(e) = self.mgr().submit(&project, kind, request, vec![]).await {
            return self.fail_day(name, date, &format!("没能开始做视频：{e:?}"));
        }
        if let Err(e) = self.finish_run(&project, &day, before).await {
            return self.fail_day(name, date, &e);
        }
        // bp can reply with its build still in the background, and that
        // build is stopped with the run: ask once more, to wait this time.
        if self.dropped(name, date) {
            return false;
        }
        if self.latest_version(&day).is_none() {
            let ask = "上一轮你回复的时候构建还没跑完，它跟着这一轮一起被停掉了，没出版本。现在重新构建，在这一轮里等构建跑完、出了版本再回复，不要放到后台。".to_string();
            if let Err(e) = self
                .mgr()
                .submit_automatic(&project, ask, RunOrigin::Rebuild)
            {
                return self.fail_day(name, date, &format!("没能让它重新构建：{e:?}"));
            }
            if let Err(e) = self.finish_run(&project, &day, None).await {
                return self.fail_day(name, date, &e);
            }
        }
        if self.dropped(name, date) {
            return false;
        }
        if let Some(secs) = self.too_short(plan, &day) {
            // Once: ask the same project to lengthen it to the template's length.
            let ask = lengthen_request(plan, secs);
            let before = self.latest_version(&day);
            if let Err(e) = self
                .mgr()
                .submit_automatic(&project, ask, RunOrigin::Lengthen)
            {
                return self.fail_day(name, date, &format!("没能让它补长：{e:?}"));
            }
            if let Err(e) = self.finish_run(&project, &day, before).await {
                return self.fail_day(name, date, &e);
            }
            if let Some(secs) = self.too_short(plan, &day) {
                return self.fail_day(name, date, &short_reason(plan, secs));
            }
        }
        let last = self.mgr().record(&project).runs.pop();
        // An earlier version (the one being redone) does not count as made.
        let latest = self.latest_version(&day);
        if latest.is_some() && (latest == before_all || latest == day.redo_from) {
            return self.fail_day(name, date, "这一轮没有出新版本");
        }
        let made = self.latest_version(&day).is_some();
        let ok = made
            && last
                .as_ref()
                .is_some_and(|r| matches!(r.status, RunStatus::Done | RunStatus::Replied));
        if self.dropped(name, date) {
            return false;
        }
        // What gets reviewed is what goes out: a draft gets its final build first.
        if ok && self.latest_is_draft(&day) {
            if let Err(e) = self.build_final(&project).await {
                return self.fail_day(name, date, &format!("{FINAL_FAILED}{e}"));
            }
        }
        // The picture check (empty screens, bursts of cuts): once, what it
        // found goes back to be fixed; after that the video goes on either way.
        if ok && !self.dropped(name, date) {
            if let Some(flaws) = self.picture_check(&project).await {
                let before = self.latest_version(&day);
                let ask = picture_request(&project, &flaws);
                let fixed = self
                    .mgr()
                    .submit_automatic(&project, ask, RunOrigin::PictureFix)
                    .is_ok()
                    && self.finish_run(&project, &day, before).await.is_ok();
                if !fixed && self.interrupted(&project) {
                    return self.fail_day(name, date, "已停止制作");
                }
                if fixed && self.latest_is_draft(&day) {
                    if let Err(e) = self.build_final(&project).await {
                        return self.fail_day(name, date, &format!("{FINAL_FAILED}{e}"));
                    }
                }
                if fixed {
                    self.picture_check(&project).await;
                }
            }
        }
        // The narration scored (tools/copy-qc.mjs, a fixed reviewer), kept
        // with the version for comparing how plans and models write.
        if ok {
            self.score_copy(&project).await;
        }
        if ok {
            self.with_state(name, |st| {
                if let Some(d) = st.items.get_mut(date) {
                    // A hot item given up meanwhile stays given up.
                    if d.is_hot() && d.status == ItemStatus::Failed {
                        return;
                    }
                    d.status = ItemStatus::Review;
                    d.redo_from = None;
                }
            });
            !self.dropped(name, date)
        } else {
            let why = last
                .and_then(|r| r.error)
                .unwrap_or_else(|| "视频没做出来".into());
            self.fail_day(name, date, &why)
        }
    }

    fn interrupted(&self, project: &str) -> bool {
        self.mgr()
            .record(project)
            .runs
            .last()
            .is_some_and(|r| r.status == RunStatus::Interrupted)
    }

    /// Wait for the project's run to end, and for a build it left rendering
    /// in the background (no version newer than `before` yet). Err when it
    /// ran over its time and was stopped.
    async fn finish_run(
        &self,
        project: &str,
        day: &Item,
        before: Option<String>,
    ) -> Result<(), String> {
        let started = std::time::Instant::now();
        while self.mgr().active_run(project).is_some() && started.elapsed() < VIDEO_LIMIT {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if self.mgr().active_run(project).is_some() {
            // Over its time: stop it, so two videos never render at once.
            self.mgr().stop_run(project, None);
            let stopping = std::time::Instant::now();
            while self.mgr().active_run(project).is_some()
                && stopping.elapsed() < Duration::from_secs(60)
            {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            return Err("做得太久，停掉了".into());
        }
        // A manual stop isn't a dropped build: don't submit the automatic retry.
        if self.interrupted(project) {
            return Err("已停止制作".into());
        }
        // The run may reply while its build still renders in the background:
        // wait for that build rather than call the video a failure.
        while self.latest_version(day) == before
            && building(project)
            && started.elapsed() < VIDEO_LIMIT
        {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Ok(())
    }

    fn latest_is_draft(&self, day: &Item) -> bool {
        day.project
            .as_deref()
            .and_then(|p| index::find_project(self.root(), p))
            .and_then(|p| index::versions(&p.dir).pop())
            .is_some_and(|v| v.draft)
    }

    /// `bun run build <project>` without `--draft`, in the video repo: the
    /// same video at full quality, as a new version. Err with the build's
    /// last lines when it fails, runs over its time, or leaves a draft.
    async fn build_final(&self, project: &str) -> Result<(), String> {
        let mut cmd = tokio::process::Command::new("bun");
        cmd.args(["run", "build", project, "--note", "正式版（发布用）"])
            .current_dir(self.root())
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        let out = match tokio::time::timeout(VIDEO_LIMIT, cmd.output()).await {
            Err(_) => return Err("构建太久，停掉了".into()),
            Ok(Err(e)) => return Err(format!("跑不起来 bun：{e}")),
            Ok(Ok(o)) => o,
        };
        if !out.status.success() {
            return Err(build_error(&format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            )));
        }
        let day = Item {
            project: Some(project.to_string()),
            ..Item::planned("", 0, "")
        };
        if self.latest_is_draft(&day) {
            return Err("构建跑完了，最新一版还是草稿".into());
        }
        Ok(())
    }

    /// `bun tools/qc.mjs` on the latest version: what it found when the
    /// video fails, None when it passes or the repo has no such check.
    async fn picture_check(&self, project: &str) -> Option<String> {
        if !self.root().join("tools/qc.mjs").exists() {
            return None;
        }
        let mut cmd = tokio::process::Command::new("bun");
        cmd.args(["tools/qc.mjs", project])
            .current_dir(self.root())
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        let out = tokio::time::timeout(Duration::from_secs(20 * 60), cmd.output())
            .await
            .ok()?
            .ok()?;
        (out.status.code() == Some(1))
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// `bun tools/copy-qc.mjs <project> --judge`: writes `copy.json` next to
    /// the version; nothing waits on its result.
    async fn score_copy(&self, project: &str) {
        if !self.root().join("tools/copy-qc.mjs").exists() {
            return;
        }
        let mut cmd = tokio::process::Command::new("bun");
        cmd.args(["tools/copy-qc.mjs", project, "--judge"])
            .current_dir(self.root())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let _ = tokio::time::timeout(Duration::from_secs(20 * 60), cmd.status()).await;
    }

    /// The latest version's length in seconds when it is under the plan's
    /// floor; None when long enough, with no floor, or not measured.
    fn too_short(&self, plan: &PlanConfig, day: &Item) -> Option<f64> {
        let floor = floor_seconds(plan, day);
        let p = index::find_project(self.root(), day.project.as_deref()?)?;
        let secs = index::versions(&p.dir).pop()?.duration?;
        (secs < floor).then_some(secs)
    }

    /// The video did not come out: say so once; `redo_item` tries again.
    /// A hot item given up while its video was being made: the run's
    /// leftovers change nothing about it any more.
    fn dropped(&self, name: &str, date: &str) -> bool {
        self.state(name)
            .items
            .get(date)
            .is_some_and(|d| d.is_hot() && d.status == ItemStatus::Failed)
    }

    fn fail_day(&self, name: &str, date: &str, why: &str) -> bool {
        if self.dropped(name, date) {
            return false;
        }
        let item = self.with_state(name, |st| {
            let d = st.items.get_mut(date)?;
            d.status = ItemStatus::Failed;
            d.error = Some(why.to_string());
            Some(d.clone())
        });
        if let (Some(d), Some(plan)) = (item, load_plan(self.root(), name)) {
            self.mgr().notify(
                &plan.product,
                &format!("没做出来：「{}」{why}，可以在运营里重做", d.title()),
                d.project.as_deref().unwrap_or(""),
            );
        }
        false
    }

    /// Make the video again: one that did not come out, or one made but
    /// not wanted, or one a platform refused (nothing of it went out yet).
    /// `why`, when given, is added to the item's brief for the agent.
    pub fn redo_item(&self, name: &str, id: &str, why: &str) -> Result<Item, String> {
        let replaced = self
            .state(name)
            .items
            .get(id)
            .and_then(|d| self.latest_version(d));
        self.with_state(name, |st| {
            let d = st.items.get_mut(id).ok_or("没有这一条")?;
            let redoable = matches!(
                d.status,
                ItemStatus::Failed | ItemStatus::Review | ItemStatus::Confirmed
            ) && d
                .posts
                .values()
                .all(|p| matches!(p.status, ItemStatus::Planned | ItemStatus::Failed));
            if !redoable {
                return Err("已经发出（或正在发）的不能重做".to_string());
            }
            // A platform that refused the old video takes the new one at its new time.
            for p in d.posts.values_mut() {
                p.status = ItemStatus::Planned;
                p.due.clear();
                p.error = None;
                p.publication = None;
                p.retries = 0;
            }
            d.status = ItemStatus::Planned;
            d.confirmed_version = None;
            d.error = None;
            d.redo_from = replaced;
            if !why.trim().is_empty() {
                d.brief = format!("{}\n\n重做（用户要求）：{}", d.brief.trim_end(), why.trim());
            }
            Ok(d.clone())
        })
        .inspect(|_| self.start_generating())
    }

    /// `projects/demo/<plan>-<MMDD>-<slot>`, with `-2`… when taken.
    fn claim_project(&self, name: &str, date: &str, slot: u32) -> std::io::Result<String> {
        let parent = self.root().join("projects").join("demo");
        std::fs::create_dir_all(&parent)?;
        let base = format!(
            "{name}-{}-{slot}",
            date.get(5..).unwrap_or(date).replace('-', "")
        );
        let taken: Vec<String> = index::list_projects(self.root())
            .into_iter()
            .map(|p| p.name)
            .collect();
        for n in 1.. {
            let candidate = if n == 1 {
                base.clone()
            } else {
                format!("{base}-{n}")
            };
            if taken.contains(&candidate) {
                continue;
            }
            match std::fs::create_dir(parent.join(&candidate)) {
                Ok(()) => return Ok(candidate),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        unreachable!()
    }

    /// The user confirms one version of an item's video, with the copy to
    /// post on each platform (platforms it leaves out keep the scheduled copy).
    pub fn confirm_item(
        &self,
        name: &str,
        id: &str,
        version: &str,
        copy: BTreeMap<String, PlatformCopy>,
    ) -> Result<Item, String> {
        let item = self
            .state(name)
            .items
            .get(id)
            .cloned()
            .ok_or("没有这一条")?;
        let plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        let mut merged = item.copy.clone();
        for (p, c) in copy {
            merged.insert(
                p,
                PlatformCopy {
                    title: c.title.trim().to_string(),
                    desc: c.desc,
                },
            );
        }
        let accounts = plan.accounts();
        check_copy(&plan, &merged)?;
        if !matches!(
            self.effective_status(&item),
            ItemStatus::Review | ItemStatus::Confirmed | ItemStatus::Failed
        ) {
            return Err("这一条现在不能确认".into());
        }
        // Some platform already went out: the failed ones are sent again
        // with 重发; confirming again would move the whole item to a new slot.
        if item
            .posts
            .values()
            .any(|p| !matches!(p.status, ItemStatus::Planned | ItemStatus::Failed))
        {
            return Err("这一条已经有平台发出去了，没发成的平台点「重发」".into());
        }
        if self.latest_version(&item).as_deref() != Some(version) {
            return Err("只能确认最新的一版".into());
        }
        Ok(self.with_state(name, |st| {
            let d = st.items.get_mut(id).expect("checked above");
            d.status = ItemStatus::Confirmed;
            d.confirmed_version = Some(version.to_string());
            d.copy = merged;
            for a in &accounts {
                let post = d.posts.entry(a.platform.clone()).or_insert(PlatformPost {
                    due: String::new(),
                    status: ItemStatus::Planned,
                    account_id: String::new(),
                    nickname: String::new(),
                    publication: None,
                    url: None,
                    error: None,
                    retries: 0,
                });
                // The account it was confirmed for, not whatever plan.toml says by then.
                if post.status == ItemStatus::Planned {
                    post.account_id = a.account_id.clone();
                    post.nickname = a.nickname.clone();
                }
            }
            d.error = None;
            d.clone()
        }))
    }

    /// Confirm, and when its time is already past move it to the next free
    /// slot: a late confirmation never goes out at once.
    pub fn confirm_and_schedule(
        &self,
        name: &str,
        id: &str,
        version: &str,
        copy: BTreeMap<String, PlatformCopy>,
        now: chrono::DateTime<chrono::Local>,
    ) -> Result<Item, String> {
        let item = self.confirm_item(name, id, version, copy)?;
        let plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        if overdue(&item, now.naive_local()) {
            self.reschedule(&plan, &item, now.naive_local());
        }
        Ok(self.state(name).items.get(id).cloned().unwrap_or(item))
    }

    /// Post a platform that failed, or whose outcome is unclear, again: the
    /// others are left as they are. Either may have gone out: look first.
    pub async fn retry_item_platform(
        &self,
        name: &str,
        id: &str,
        platform: &str,
    ) -> Result<Item, String> {
        let item = self
            .state(name)
            .items
            .get(id)
            .cloned()
            .ok_or("没有这一条")?;
        let post = item
            .posts
            .get(platform)
            .filter(|p| matches!(p.status, ItemStatus::Failed | ItemStatus::Unclear))
            .cloned()
            .ok_or("这个平台没有失败，不用重发")?;
        if let (Some(project), Some(pid)) = (item.project.as_deref(), post.publication.as_deref()) {
            if let Ok(p) = self.mgr().verify_publication(project, pid).await {
                if p.status == crate::serve::creation::model::PubStatus::Published {
                    self.with_state(name, |st| {
                        if let Some(x) =
                            st.items.get_mut(id).and_then(|d| d.posts.get_mut(platform))
                        {
                            x.status = ItemStatus::Posted;
                            x.url = p.url.clone();
                            x.error = None;
                        }
                        if let Some(d) = st.items.get_mut(id) {
                            d.status = ItemStatus::Posting;
                        }
                    });
                    if let Some(plan) = load_plan(self.root(), name) {
                        self.finish(&plan, id);
                    }
                    return self
                        .state(name)
                        .items
                        .get(id)
                        .cloned()
                        .ok_or("没有这一条".into());
                }
            }
        }
        let due = chrono::Local::now().format(TIME).to_string();
        self.with_state(name, |st| {
            let d = st.items.get_mut(id).ok_or("没有这一条")?;
            let post = d.posts.get_mut(platform).ok_or("没有这个平台")?;
            post.status = ItemStatus::Planned;
            post.due = due;
            post.error = None;
            // The failed publication is history; the next one replaces it.
            post.publication = None;
            d.status = ItemStatus::Posting;
            d.error = None;
            Ok(d.clone())
        })
    }

    /// Change an item's copy before it is confirmed.
    pub fn set_copy(
        &self,
        name: &str,
        id: &str,
        copy: BTreeMap<String, PlatformCopy>,
    ) -> Result<Item, String> {
        self.with_state(name, |st| {
            let d = st.items.get_mut(id).ok_or("没有这一条")?;
            if !matches!(
                d.status,
                ItemStatus::Planned
                    | ItemStatus::Generating
                    | ItemStatus::Review
                    | ItemStatus::Failed
            ) {
                return Err("这一条已经确认或发出，文案不能再改".to_string());
            }
            for (p, c) in copy {
                d.copy.insert(p, c);
            }
            Ok(d.clone())
        })
    }

    /// Turn the plan's auto-publish switch. Off: what has not started going
    /// out waits for the user again (being posted is left to finish).
    pub fn set_auto_publish(&self, name: &str, on: bool) -> Result<PlanConfig, String> {
        let mut plan = load_plan(self.root(), name).ok_or("没有这个运营计划")?;
        plan.auto_publish = on;
        super::save_plan(self.root(), &plan).map_err(|e| e.to_string())?;
        if !on {
            self.with_state(name, |st| {
                for d in st.items.values_mut() {
                    if d.status == ItemStatus::Confirmed {
                        d.status = ItemStatus::Review;
                        d.confirmed_version = None;
                    }
                }
            });
        }
        Ok(plan)
    }

    /// After the plan is saved: platforms it no longer posts to are not
    /// posted to by what has not gone out yet either.
    pub fn forget_dropped_platforms(&self, plan: &PlanConfig) {
        let keep: Vec<String> = plan.accounts().into_iter().map(|a| a.platform).collect();
        self.with_state(&plan.name, |st| st.drop_platforms_not_in(&keep));
    }

    /// The day a creation project is for, for its chat.
    pub fn item_for_project(&self, project: &str) -> Option<Value> {
        for plan in super::plans(self.root()) {
            let st = self.state(&plan.name);
            if let Some(d) = st
                .items
                .values()
                .find(|d| d.project.as_deref() == Some(project))
            {
                let mut v = self.item_json(d);
                v["plan"] = json!(plan.name);
                v["postAt"] = json!(d.post_at.get(11..).unwrap_or(&plan.post_at));
                v["nickname"] = json!(plan
                    .accounts()
                    .first()
                    .map(|a| a.nickname.clone())
                    .unwrap_or_default());
                return Some(v);
            }
        }
        None
    }
}

/// `Item::post_at` and `PlatformPost::due`.
const TIME: &str = "%Y-%m-%dT%H:%M";

/// A confirmed item found this much after its time (the Mac slept) moves
/// to the next free slot instead of going out late.
const POST_GRACE_MINUTES: i64 = 30;

/// Two posts of a topic closer than this crowd each other: the later one
/// moves (the slot table itself may space slots under two hours, 20:00 and
/// 21:45, and those stand).
const CROWDED_MINUTES: i64 = 60;

/// A hot item not on its way out this long after it was found is dropped.
const HOT_DEADLINE_MINUTES: i64 = 150;

/// A hot item found more than the deadline ago.
fn past_hot_deadline(item: &Item, now: chrono::NaiveDateTime) -> bool {
    item.hot
        .as_ref()
        .and_then(|h| chrono::NaiveDateTime::parse_from_str(&h.found_at, TIME).ok())
        .is_some_and(|found| (now - found).num_minutes() > HOT_DEADLINE_MINUTES)
}

/// A hot item past its deadline that has not begun going out.
fn hot_expired(item: &Item, now: chrono::NaiveDateTime) -> bool {
    let going = matches!(
        item.status,
        ItemStatus::Posting | ItemStatus::Posted | ItemStatus::Unclear | ItemStatus::Failed
    ) || item.posts.values().any(|p| {
        matches!(
            p.status,
            ItemStatus::Posting | ItemStatus::Posted | ItemStatus::Unclear
        )
    });
    !going && past_hot_deadline(item, now)
}

/// Its time is past by more than the grace.
fn overdue(item: &Item, now: chrono::NaiveDateTime) -> bool {
    item.post_time()
        .is_some_and(|t| (now - t).num_minutes() > POST_GRACE_MINUTES)
}

impl super::Ops {
    /// The regular check, for every plan: settle posts, keep the videos
    /// coming, move late items, post what is due, fetch the numbers and
    /// wake the agent for its daily work.
    pub async fn tick(&self, now: chrono::DateTime<chrono::Local>) {
        if !self.enabled() {
            return;
        }
        for plan in super::plans(self.root()) {
            self.tick_plan(&plan, now).await;
        }
    }

    /// `tick`, unless one is running already (amux's own timer and the
    /// hourly `amux ops tick` may meet); true when it ran.
    pub async fn tick_if_free(&self, now: chrono::DateTime<chrono::Local>) -> bool {
        if !self.enabled() {
            return false;
        }
        let Ok(_held) = self.inner.ticking.try_lock() else {
            return false;
        };
        self.tick(now).await;
        true
    }

    /// Tag each of the plan's projects with its product, so the creation
    /// list can show a topic's videos on their own.
    pub(crate) fn tag_projects(&self, plan: &PlanConfig) {
        let projects: BTreeSet<String> = self
            .state(&plan.name)
            .items
            .values()
            .filter_map(|d| d.project.clone())
            .collect();
        for p in projects {
            if index::find_project(self.root(), &p).is_some() {
                let _ = self.mgr().add_tag(&p, &plan.product);
            }
        }
    }

    /// A direct post's HTTP answer can be lost while the app keeps uploading.
    /// Adopt a post that is already visible on the platform, so the item does
    /// not sit in `Posting` until the client gives up.
    async fn reconcile_publishing(&self, plan: &PlanConfig, now: chrono::DateTime<chrono::Local>) {
        let items: Vec<Item> = self
            .state(&plan.name)
            .items
            .into_values()
            .filter(|d| d.status == ItemStatus::Posting)
            .collect();
        for item in items {
            let Some(project) = item.project.clone() else {
                continue;
            };
            for post in item.posts.values() {
                if post.status != ItemStatus::Posting {
                    continue;
                }
                let Some(pid) = post.publication.as_deref() else {
                    continue;
                };
                let record = self.mgr().record(&project);
                let Some(pubn) = record.publications.iter().find(|p| p.id == pid) else {
                    continue;
                };
                if pubn.status != crate::serve::creation::model::PubStatus::Publishing {
                    continue;
                }
                let young = pubn
                    .publish_started_at
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .is_some_and(|s| {
                        now.naive_utc() - s.naive_utc() < chrono::Duration::minutes(2)
                    });
                if young {
                    continue;
                }
                if self.mgr().reconcile_publishing(&project, pid).await.is_ok() {
                    self.settle_posting(plan, now.naive_local());
                }
                // One platform per tick: the check can take a while.
                return;
            }
        }
    }

    /// Unknown means "maybe": look again on later ticks for up to three hours.
    /// Without this a post that appears after the first check (审核, a slow
    /// upload, a busy 薯薯) stays unclear until a person calls retry.
    async fn recheck_unclear(&self, plan: &PlanConfig, now: chrono::DateTime<chrono::Local>) {
        let mut checked = 0;
        let items: Vec<Item> = self
            .state(&plan.name)
            .items
            .into_values()
            .filter(|d| d.status == ItemStatus::Unclear)
            .collect();
        for item in items {
            if checked >= 2 {
                break;
            }
            let Some(project) = item.project.clone() else {
                continue;
            };
            for post in item.posts.values() {
                if checked >= 2 {
                    break;
                }
                if post.status != ItemStatus::Unclear {
                    continue;
                }
                let Some(pid) = post.publication.as_deref() else {
                    continue;
                };
                let too_old = chrono::NaiveDateTime::parse_from_str(&post.due, TIME)
                    .is_ok_and(|d| now.naive_local() - d > chrono::Duration::minutes(180));
                if too_old {
                    continue;
                }
                let _ = self.mgr().verify_publication(&project, pid).await;
                self.settle_posting(plan, now.naive_local());
                checked += 1;
            }
        }
    }

    pub(crate) async fn tick_plan(&self, plan: &PlanConfig, now: chrono::DateTime<chrono::Local>) {
        use chrono::Timelike;
        let name = plan.name.as_str();
        let today = now.format("%Y-%m-%d").to_string();
        let minute = now.hour() * 60 + now.minute();
        self.settle_posting(plan, now.naive_local());
        self.reconcile_publishing(plan, now).await;
        self.recheck_unclear(plan, now).await;
        self.tag_projects(plan);
        self.align_posted_times(name);
        self.recover_rebuilt(plan);
        self.expire_hot(plan, now.naive_local());
        self.start_generating();
        self.start_hot();
        self.move_items(plan, now.naive_local());
        self.post_due(plan, now.naive_local()).await;
        self.fetch_metrics(plan, now).await;
        // Topics plan tomorrow at `plan_at`; older plans after their post.
        let duty_at = if plan.accounts.is_empty() {
            &plan.post_at
        } else {
            &plan.plan_at
        };
        let Some(due) = super::post_minutes(duty_at) else {
            return;
        };
        if minute < due {
            return;
        }
        let st = self.state(name);
        let posting = self
            .state(name)
            .items
            .values()
            .any(|d| d.status == ItemStatus::Posting);
        if st.last_duty.as_deref() != Some(today.as_str()) && !posting && !self.agent_busy(name) {
            self.with_state(name, |st| st.last_duty = Some(today.clone()));
            // The agent answers comments in its duty: give it today's.
            self.fetch_comments(plan, &today).await;
            let _ = self.say(
                name,
                super::agent::Ask::DailyDuty {
                    today: today.clone(),
                },
            );
        }
    }

    /// Auto-confirm what is ready when the switch is on; move items whose
    /// time passed unconfirmed (or long ago) to the next free slot; start
    /// posting confirmed items whose time has come.
    fn move_items(&self, plan: &PlanConfig, now: chrono::NaiveDateTime) {
        let name = plan.name.as_str();
        if plan.auto_publish {
            for d in self.state(name).items.into_values() {
                if self.effective_status(&d) != ItemStatus::Review {
                    continue;
                }
                // Past its deadline: never confirmed, whatever wrote Review.
                if past_hot_deadline(&d, now) {
                    continue;
                }
                // The switch may have been turned off since this tick began.
                if !load_plan(self.root(), name).is_some_and(|p| p.auto_publish) {
                    break;
                }
                let Some(version) = self.latest_version(&d) else {
                    continue;
                };
                if let Err(e) = self.confirm_item(name, &d.id, &version, BTreeMap::new()) {
                    self.with_state(name, |st| {
                        if let Some(x) = st.items.get_mut(&d.id) {
                            x.status = ItemStatus::Failed;
                            x.error = Some(e.clone());
                        }
                    });
                    self.mgr().notify(
                        &plan.product,
                        &format!("没能自动发：「{}」{e}", d.title()),
                        d.project.as_deref().unwrap_or(""),
                    );
                }
            }
        }
        let mut items: Vec<Item> = self.state(name).items.into_values().collect();
        items.sort_by(|a, b| a.post_at.cmp(&b.post_at));
        for d in items {
            // A hot item goes out the moment it is confirmed, however late
            // or close to another post, and is never moved to a slot.
            if d.is_hot() {
                if self.effective_status(&d) == ItemStatus::Confirmed && !past_hot_deadline(&d, now)
                {
                    let at = now.format(TIME).to_string();
                    self.with_state(name, |st| {
                        if let Some(x) = st.items.get_mut(&d.id) {
                            x.post_at = at.clone();
                        }
                    });
                    let d = Item { post_at: at, ..d };
                    self.begin_posting(plan, &d);
                }
                continue;
            }
            let Some(t) = d.post_time() else { continue };
            if t > now {
                continue;
            }
            // Another post of this topic is too close: this one waits its
            // turn. Hot posts do not count.
            let crowded = self.state(name).items.values().any(|x| {
                x.id != d.id
                    && !x.is_hot()
                    && matches!(
                        x.status,
                        ItemStatus::Posting | ItemStatus::Posted | ItemStatus::Unclear
                    )
                    && x.post_time()
                        .is_some_and(|xt| (t - xt).num_minutes().abs() < CROWDED_MINUTES)
            });
            match self.effective_status(&d) {
                ItemStatus::Confirmed if !overdue(&d, now) && !crowded => {
                    self.begin_posting(plan, &d)
                }
                ItemStatus::Confirmed
                | ItemStatus::Planned
                | ItemStatus::Generating
                | ItemStatus::Review => {
                    let to = self.reschedule(plan, &d, now);
                    let why = match self.effective_status(&d) {
                        ItemStatus::Confirmed if crowded => "和上一条离得太近",
                        ItemStatus::Confirmed => "错过了时间（Mac 没醒着）",
                        ItemStatus::Review => "还没确认",
                        _ => "视频还没做好",
                    };
                    self.mgr().notify(
                        &plan.product,
                        &format!(
                            "「{}」{why}，顺延到 {}",
                            d.title(),
                            to.format("%m-%d %H:%M")
                        ),
                        d.project.as_deref().unwrap_or(""),
                    );
                }
                _ => {}
            }
        }
    }

    /// Hot items past their deadline fail, their run stopped: stale news
    /// is not posted.
    fn expire_hot(&self, plan: &PlanConfig, now: chrono::NaiveDateTime) {
        const WHY: &str = "热点过了两个半小时还没发出去，不发了";
        let expired: Vec<Item> = self
            .state(&plan.name)
            .items
            .into_values()
            .filter(|d| hot_expired(d, now))
            .collect();
        for d in expired {
            self.with_state(&plan.name, |st| {
                if let Some(x) = st.items.get_mut(&d.id) {
                    x.status = ItemStatus::Failed;
                    x.error = Some(WHY.into());
                }
            });
            let project = d.project.as_deref().unwrap_or("");
            if !project.is_empty() {
                self.mgr().stop_run(project, None);
            }
            self.mgr()
                .notify(&plan.product, &format!("「{}」{WHY}", d.title()), project);
        }
    }

    /// A posted item sits at the time it actually went out (its first
    /// platform), whatever its schedule said: the board shows it on that day.
    fn align_posted_times(&self, name: &str) {
        self.with_state(name, |st| {
            for d in st.items.values_mut() {
                if d.status != ItemStatus::Posted {
                    continue;
                }
                let first = d
                    .posts
                    .values()
                    .filter(|p| p.status == ItemStatus::Posted && !p.due.is_empty())
                    .map(|p| p.due.clone())
                    .min();
                if let Some(first) = first {
                    if d.post_at != first {
                        d.post_at = first;
                    }
                }
            }
        });
    }

    /// Move an item to the next free slot from `now`; returns the new time.
    fn reschedule(
        &self,
        plan: &PlanConfig,
        item: &Item,
        now: chrono::NaiveDateTime,
    ) -> chrono::NaiveDateTime {
        let taken: Vec<chrono::NaiveDateTime> = self
            .state(&plan.name)
            .items
            .values()
            .filter(|d| d.id != item.id)
            .filter_map(|d| {
                let t = d.post_time()?;
                let used = match d.status {
                    ItemStatus::Posting | ItemStatus::Posted | ItemStatus::Unclear => true,
                    // Another late one is about to move too: its old time is free.
                    ItemStatus::Planned
                    | ItemStatus::Generating
                    | ItemStatus::Review
                    | ItemStatus::Confirmed => t >= now,
                    _ => false,
                };
                used.then_some(t)
            })
            .collect();
        let to = super::slots::next_free(&plan.slots_or_post_at(), now, &taken);
        self.with_state(&plan.name, |st| {
            if let Some(d) = st.items.get_mut(&item.id) {
                d.post_at = to.format(TIME).to_string();
            }
        });
        to
    }

    /// Mark a confirmed item `Posting` with each platform due in turn.
    fn begin_posting(&self, plan: &PlanConfig, item: &Item) {
        let accounts = plan.accounts();
        let Some(start) = item.post_time() else {
            return;
        };
        self.with_state(&plan.name, |st| {
            let Some(d) = st.items.get_mut(&item.id) else {
                return;
            };
            if d.status != ItemStatus::Confirmed {
                return;
            }
            d.status = ItemStatus::Posting;
            // An account the topic got after this item was confirmed has no
            // copy for it: it is left out rather than posted untitled.
            let goes = |a: &&super::TopicAccount| {
                d.posts.contains_key(&a.platform)
                    || d.copy
                        .get(&a.platform)
                        .is_some_and(|c| !c.title.trim().is_empty())
            };
            let accounts: Vec<_> = accounts.iter().filter(goes).cloned().collect();
            for (k, a) in accounts.iter().enumerate() {
                let due = start
                    + chrono::Duration::minutes(super::slots::PLATFORM_STAGGER_MINUTES * k as i64);
                let post = d.posts.entry(a.platform.clone()).or_insert(PlatformPost {
                    due: String::new(),
                    status: ItemStatus::Planned,
                    account_id: a.account_id.clone(),
                    nickname: a.nickname.clone(),
                    publication: None,
                    url: None,
                    error: None,
                    retries: 0,
                });
                if post.status == ItemStatus::Planned {
                    post.due = due.format(TIME).to_string();
                    if post.account_id.is_empty() {
                        post.account_id = a.account_id.clone();
                        post.nickname = a.nickname.clone();
                    }
                }
            }
        });
    }

    /// Post every platform whose time has come, one by one.
    async fn post_due(&self, plan: &PlanConfig, now: chrono::NaiveDateTime) {
        let due_time = now.format(TIME).to_string();
        let posting: Vec<Item> = self
            .state(&plan.name)
            .items
            .into_values()
            .filter(|d| d.status == ItemStatus::Posting)
            .collect();
        for item in posting {
            for (platform, post) in &item.posts {
                if post.status != ItemStatus::Planned || post.due > due_time {
                    continue;
                }
                self.post_platform(plan, &item, platform, now).await;
            }
            self.finish(plan, &item.id);
        }
    }

    async fn post_platform(
        &self,
        plan: &PlanConfig,
        item: &Item,
        platform: &str,
        now: chrono::NaiveDateTime,
    ) {
        let name = plan.name.as_str();
        let claimed = self.with_state(name, |st| {
            match st
                .items
                .get_mut(&item.id)
                .and_then(|d| d.posts.get_mut(platform))
            {
                Some(p) if p.status == ItemStatus::Planned => {
                    p.status = ItemStatus::Posting;
                    Some(p.clone())
                }
                _ => None,
            }
        });
        let Some(post) = claimed else { return };
        let fail = |why: String| {
            self.with_state(name, |st| {
                if let Some(p) = st
                    .items
                    .get_mut(&item.id)
                    .and_then(|d| d.posts.get_mut(platform))
                {
                    p.status = ItemStatus::Failed;
                    p.error = Some(why);
                }
            })
        };
        let (Some(project), Some(version)) = (item.project.clone(), item.confirmed_version.clone())
        else {
            return fail("这一条没有确认的视频".into());
        };
        // Check the account every time. A stale `ok` (last checked hours ago)
        // is not enough: 视频号 sessions expire between checks, and without this
        // the video is uploaded only to fail at the platform's login wall.
        let up = match self.mgr().shushu() {
            Ok(s) => s
                .ensure_ready(platform, &post.account_id)
                .await
                .map(|_| ())
                .map_err(|e| format!("发布前检查没通过：{}", e.message())),
            Err(_) => Err(crate::serve::creation::shushu::MCP_SETUP.to_string()),
        };
        if let Err(why) = up {
            // Nothing was uploaded yet, so trying again cannot post twice.
            let later = (now + chrono::Duration::minutes(10))
                .format(TIME)
                .to_string();
            let again = self.with_state(name, |st| {
                let p = st
                    .items
                    .get_mut(&item.id)
                    .and_then(|d| d.posts.get_mut(platform))?;
                (p.retries < 2).then(|| {
                    p.status = ItemStatus::Planned;
                    p.due = later;
                    p.retries += 1;
                    p.error = Some(why.clone());
                })
            });
            if again.is_some() {
                return;
            }
            return fail(why);
        }
        let copy = item.copy.get(platform).cloned().unwrap_or_default();
        let request = format!(
            "定时发布 · {} · 运营「{}」",
            post.due.replace('T', " "),
            plan.product
        );
        let prepared = tokio::time::timeout(
            Duration::from_secs(180),
            self.mgr().publish_now_direct(
                &project,
                &version,
                &post.account_id,
                &post.nickname,
                copy.title,
                copy.desc,
                true,
                &request,
            ),
        )
        .await;
        match prepared {
            Err(_) => fail("发布准备超时（读取视频或校验超过 3 分钟）".into()),
            Ok(Ok(p)) => {
                self.with_state(name, |st| {
                    if let Some(x) = st
                        .items
                        .get_mut(&item.id)
                        .and_then(|d| d.posts.get_mut(platform))
                    {
                        x.publication = Some(p.id.clone());
                    }
                });
                // Settle as soon as the post does, not at the next tick.
                let me = self.clone();
                let plan = plan.clone();
                tokio::spawn(async move {
                    for _ in 0..(30 * 60 / 2) {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        me.settle_posting(&plan, chrono::Local::now().naive_local());
                        let still = me
                            .state(&plan.name)
                            .items
                            .values()
                            .any(|d| d.posts.values().any(|p| p.status == ItemStatus::Posting));
                        if !still {
                            break;
                        }
                    }
                });
            }
            // The project's other post is still going out: try at the next tick.
            Ok(Err(CreationError::Busy | CreationError::Publishing)) => {
                self.with_state(name, |st| {
                    if let Some(p) = st
                        .items
                        .get_mut(&item.id)
                        .and_then(|d| d.posts.get_mut(platform))
                    {
                        p.status = ItemStatus::Planned;
                    }
                })
            }
            Ok(Err(e)) => fail(format!("{e:?}")),
        }
    }

    /// An item whose platforms have all settled takes their outcome, and
    /// the user is told once when it did not all go out.
    fn finish(&self, plan: &PlanConfig, id: &str) {
        let done = self.with_state(&plan.name, |st| {
            let d = st.items.get_mut(id)?;
            if !matches!(d.status, ItemStatus::Posting | ItemStatus::Unclear)
                || d.posts
                    .values()
                    .any(|p| matches!(p.status, ItemStatus::Planned | ItemStatus::Posting))
            {
                return None;
            }
            let before = d.status;
            d.status = if d.posts.values().any(|p| p.status == ItemStatus::Unclear) {
                ItemStatus::Unclear
            } else if d.posts.values().all(|p| p.status == ItemStatus::Posted) {
                ItemStatus::Posted
            } else {
                ItemStatus::Failed
            };
            if d.status == ItemStatus::Failed {
                d.error = Some(
                    d.posts
                        .iter()
                        .filter(|(_, p)| p.status == ItemStatus::Failed)
                        .map(|(k, p)| {
                            format!(
                                "{}：{}",
                                platform_label(k),
                                p.error.clone().unwrap_or_default()
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("；"),
                );
            }
            (before != d.status).then(|| d.clone())
        });
        let Some(d) = done else { return };
        let project = d.project.as_deref().unwrap_or("");
        match d.status {
            ItemStatus::Failed => self.mgr().notify(
                &plan.product,
                &format!(
                    "没发成：「{}」{}",
                    d.title(),
                    d.error.clone().unwrap_or_default()
                ),
                project,
            ),
            ItemStatus::Unclear => self.mgr().notify(
                &plan.product,
                &format!(
                    "结果不明：「{}」不确定发没发出去，去平台上看一眼，不会自动重发",
                    d.title()
                ),
                project,
            ),
            ItemStatus::Posted if d.is_hot() => self.mgr().notify(
                &plan.product,
                &format!("热点已发：「{}」", d.title()),
                project,
            ),
            _ => {}
        }
    }

    /// Platforms being posted take the outcome of their publications.
    fn settle_posting(&self, plan: &PlanConfig, now: chrono::NaiveDateTime) {
        use crate::serve::creation::model::PubStatus;
        let open: Vec<Item> = self
            .state(&plan.name)
            .items
            .into_values()
            .filter(|d| matches!(d.status, ItemStatus::Posting | ItemStatus::Unclear))
            .collect();
        for item in open {
            let Some(project) = item.project.as_deref() else {
                continue;
            };
            let record = self.mgr().record(project);
            for (platform, post) in &item.posts {
                let Some(id) = post.publication.as_deref() else {
                    // Marked posting but no publication came of it (amux went
                    // away in between): it may be out, so it is unclear.
                    let stuck = post.status == ItemStatus::Posting
                        && chrono::NaiveDateTime::parse_from_str(&post.due, TIME)
                            .is_ok_and(|d| (now - d).num_minutes() > POST_GRACE_MINUTES);
                    if stuck {
                        self.with_state(&plan.name, |st| {
                            if let Some(x) = st
                                .items
                                .get_mut(&item.id)
                                .and_then(|d| d.posts.get_mut(platform))
                            {
                                x.status = ItemStatus::Unclear;
                                x.error = Some("发布中断了，不确定发没发出去".into());
                            }
                        });
                    }
                    continue;
                };
                let Some(p) = record.publications.iter().find(|p| p.id == id) else {
                    continue;
                };
                let (status, url, error) = match p.status {
                    PubStatus::Published => (ItemStatus::Posted, p.url.clone(), None),
                    PubStatus::Failed => (ItemStatus::Failed, None, p.error.clone()),
                    // It may be out: never posted again, never confirmed again.
                    PubStatus::Unknown => (ItemStatus::Unclear, None, p.error.clone()),
                    _ => continue,
                };
                self.with_state(&plan.name, |st| {
                    if let Some(x) = st
                        .items
                        .get_mut(&item.id)
                        .and_then(|d| d.posts.get_mut(platform))
                    {
                        x.status = status;
                        x.url = url;
                        x.error = error;
                    }
                });
            }
            self.finish(plan, &item.id);
        }
    }

    /// Every account's posts and their numbers, for the agent, four times
    /// a day; and a one-time note for each of ours that looks limited.
    async fn fetch_metrics(&self, plan: &PlanConfig, now: chrono::DateTime<chrono::Local>) {
        use chrono::Timelike;
        let today = now.format("%Y-%m-%d").to_string();
        let bucket = format!("{today}#{}", now.hour() / 6);
        if self.state(&plan.name).last_metrics.as_deref() == Some(bucket.as_str()) {
            return;
        }
        let Ok(shushu) = self.mgr().shushu() else {
            return;
        };
        let dir = self
            .root()
            .join("operations")
            .join(&plan.name)
            .join("metrics");
        let _ = std::fs::create_dir_all(&dir);
        let mut posts: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        for a in plan.accounts() {
            let Ok(list) = super::metrics::fetch_all(&shushu, &a).await else {
                continue;
            };
            let _ = std::fs::write(
                dir.join(format!("{today}-{}.json", a.platform)),
                serde_json::to_vec_pretty(&list).unwrap_or_default(),
            );
            posts.insert(a.platform, list);
        }
        if posts.is_empty() {
            // Nothing came back: try again at the next tick.
            return;
        }
        self.with_state(&plan.name, |st| st.last_metrics = Some(bucket));
        let mut ours = Vec::new();
        for d in self.state(&plan.name).items.values() {
            let Some(project) = d.project.as_deref() else {
                continue;
            };
            let record = self.mgr().record(project);
            for (platform, post) in &d.posts {
                let note = post.publication.as_deref().and_then(|id| {
                    record
                        .publications
                        .iter()
                        .find(|p| p.id == id)
                        .and_then(|p| p.note_id.clone())
                });
                if let Some(note_id) = note {
                    ours.push(super::metrics::Ours {
                        item_id: d.id.clone(),
                        title: d.title().to_string(),
                        platform: platform.clone(),
                        note_id,
                    });
                }
            }
        }
        for l in super::metrics::suspected_limits(&ours, &posts, now.with_timezone(&chrono::Utc)) {
            let key = format!("{}|{}", l.item_id, l.platform);
            if self.with_state(&plan.name, |st| st.limited.insert(key)) {
                self.mgr().notify(
                    &plan.product,
                    &format!(
                        "疑似限流 · {}：「{}」{}",
                        platform_label(&l.platform),
                        l.title,
                        l.reason
                    ),
                    "",
                );
            }
        }
    }
}

/// What the day's creation run is asked to make (the brief's 诉求).
fn video_request(plan: &PlanConfig, day: &Item) -> String {
    format!(
        "{}（运营计划「{}」{} 这一条）\n\n{}",
        if day.topic.is_empty() {
            day.title()
        } else {
            &day.topic
        },
        plan.product,
        day.date,
        day.brief
    )
}

/// The shortest a day's video may be, in seconds: none for a short.
/// Every account of the plan has copy its platform takes.
pub(crate) fn check_copy(
    plan: &PlanConfig,
    copy: &BTreeMap<String, PlatformCopy>,
) -> Result<(), String> {
    for a in plan.accounts() {
        let c = copy.get(&a.platform).cloned().unwrap_or_default();
        crate::serve::creation::publish::check_draft_for(&a.platform, &c.title, &c.desc)?;
    }
    Ok(())
}

fn floor_seconds(plan: &PlanConfig, day: &Item) -> f64 {
    if plan.is_short(&day.date, day.slot) {
        return 0.0;
    }
    f64::from(plan.min_video_minutes()) * 60.0
}

fn minutes_seconds(secs: f64) -> String {
    let s = secs.round() as u64;
    format!("{} 分 {} 秒", s / 60, s % 60)
}

fn short_reason(plan: &PlanConfig, secs: f64) -> String {
    format!(
        "成片只有 {}，不到 {} 分钟",
        minutes_seconds(secs),
        plan.min_video_minutes()
    )
}

/// The follow-up asking a too-short video to be made to its length.
fn lengthen_request(plan: &PlanConfig, secs: f64) -> String {
    if !plan.uses_night_talk() {
        return format!(
            "{}。照 brief 的规格补到不少于 {} 分钟：补内容，不要放慢语速、拉长静帧或重复来凑时长，重新构建出新版本。这一轮里要等构建跑完、出了版本再回复。",
            short_reason(plan, secs),
            plan.min_video_minutes()
        );
    }
    format!(
        "{}。照 brief 的规格补长到 {}–20 分钟：按章节补内容（多讲观众会追问的部分，不要放慢语速、拉长静帧或重复来凑时长），素材跟着补足，重新构建出新版本。这一轮里要等构建跑完、出了版本再回复。",
        short_reason(plan, secs),
        plan.min_video_minutes()
    )
}

/// The run asking for a redone video: what to change, on top of `version`.
fn redo_request(day: &Item, version: &str) -> String {
    let why = day
        .brief
        .rsplit_once("重做（用户要求）：")
        .map(|(_, w)| w.trim())
        .filter(|w| !w.is_empty())
        .map(|w| format!("要改的：{w}\n\n"))
        .unwrap_or_default();
    format!(
        "这一条要重做。{why}brief.md 已经按运营计划现在的做法重写过，「## 规格」以它为准，和 {version} 不一样的地方照新的改。\
         在 {version} 的基础上改，不要因为已经有版本就不动：改完重新构建，出一个新版本（`--note \"重做\"`）。\
         这一轮里要等构建跑完、出了版本再回复。"
    )
}

/// The follow-up asking a video that failed the picture check to be fixed.
fn picture_request(project: &str, flaws: &str) -> String {
    format!(
        "画面体检（bun tools/qc.mjs）没过，看片的人最受不了这两种：\n{flaws}\n\n\
         空画面：把那几秒该出现的画面补上（多半是卡片里内容的出现时刻写晚了，或者素材没取到）。\
         快切：把挤在一起的那几个镜头合并，每个至少留 2 秒；素材本身一闪一闪的换一段稳的。\
         「不到 1 秒就切走」的也顺手改掉。改完重新构建出新版本，再跑 `bun tools/qc.mjs {project}` 确认合格。\
         这一轮里要等构建跑完、出了版本再回复。"
    )
}

/// The brief's `## 规格` for a day's video.
fn video_spec(plan: &PlanConfig, day: &Item) -> String {
    if !plan.accounts.is_empty() {
        let titles: Vec<String> = day
            .copy
            .iter()
            .map(|(p, c)| format!("{}「{}」", platform_label(p), c.title))
            .collect();
        let short = plan.is_short(&day.date, day.slot);
        if short && plan.is_quanzhanshuo() {
            return format!(
                "## 规格（运营选题「{product}」的早间短视频，必须照做）\n\n\
                 - 这一条是短视频：成片 1–3 分钟，单段一口气讲完一个点，不分章节、不做成长视频。开头 3 秒内抛出最抓人的问题或反常识的结论，结尾一句话引导去主页看完整版。\n\
                 - 做法：画风、画幅、音色照这个选题的长视频（第一期 `{template}`，读它的 brief）；brief 里点名了某期长视频，就拷那个项目的素材和画面来剪，只讲它最精彩的那一段。\n\
                 - {facts}。\n\
                 - 发布标题：{titles}\n\
                 - 这一轮里要等构建跑完、出了版本再回复，不要留着后台构建先结束。\n",
                product = plan.product,
                template = plan.template,
                facts = plan.facts(),
                titles = titles.join("；"),
            );
        }
        if !plan.uses_night_talk() {
            let how = if plan.method.is_empty() {
                format!("做法：{}", plan.template_instructions())
            } else {
                format!(
                    "做法（用户定的）：{}\n\
                     - 照着做的项目是 `{}`：读它的 brief，版式和代码从它拷来起步，这一期的内容按这条的 brief 换掉。",
                    plan.method, plan.template
                )
            };
            let duration = if short {
                "短视频，成片 1–3 分钟，围绕一个重点展开。".to_string()
            } else {
                format!(
                    "成片不少于 {} 分钟，这是硬要求；不够会被退回补长。",
                    plan.min_video_minutes()
                )
            };
            return format!(
                "## 规格（运营选题「{product}」，必须照做）\n\n\
                 - {how}\n\
                 - 时长：{duration}\n\
                 - {facts}。\n\
                 - 发布标题：{titles}\n\
                 - 这一轮里要等构建跑完、出了版本再回复，不要留着后台构建先结束。\n",
                product = plan.product,
                facts = plan.facts(),
                titles = titles.join("；"),
            );
        }
        return format!(
            "## 规格（运营选题「{product}」，必须照做）\n\n\
             - 做法：按仓库 AGENTS.md 第 8 节「夜航口播间」做（kit `night-talk`，第一期是 `{template}`，读它的 brief）。本账号和第 8 节不同的地方以这里为准：3:4 竖版（1080 × 1440）、{voice} 音色、10–20 分钟按章节分多段（不要做成一两分钟的单段短片）、配乐 `voice.bed` 写 -6（用户 2026-11-10 定的，比第 8 节的 -12 大）。\n\
             - 每期都一样的部分用 `kits/quanzhanshuo`（仓库 AGENTS.md「kits/」一节，用户 2026-11-26 定的，各期封面和大字不能再一期一个样）：封面写成 `await makeCover(import.meta.url, {{ photo, focus, title, hi, tags }})`，资料照片、影像、pop 大字（统一金黄，不传 popColor）、信息卡、章节栏、字幕、makeSeg 都从 kit 引用，不要拷进项目改。项目 `shared/ui.mjs` 只写这期的口播间 `host()` 和地图 / 插画配色（`export *` kit 再 `useRoom({{ host, dir }})`），口播间代码可以从最近一期拷来再按这期重画。黑底标题卡写 `title(标题, 副标题)`，上面不加「全占说」之类的小字。\n\
             - 开场：场景冷开场（用户 2026-11-27 定）——从一个具体的时刻、画面讲起，20 秒内抛出这期的核心问题，接标题卡直接进第一章。不要「今天讲 N 件事」的目录卡，台词里也不要把要讲的几件事先念一遍；brief 的章节建议是给你排结构用的，不进开场。`bun tools/copy-qc.mjs` 报「开场在列目录」就是没做到。\n\
             - 时长：成片不少于 {min} 分钟，这是硬要求；不够会被退回补长。\n\
             - 口播间按这期主题重画：拷来的 `shared/ui.mjs` 里属于那一期的东西都要换掉——墙上的画（讲北约就挂一张 1949 年的欧洲地图，讲百慕大挂一张旧航海图）、书架上的摆件、这期的配色常量和注释；不要原样沿用拷来的那张地图。\n\
             - 视角：站在中国观众的角度讲——从他们大概知道的那一点开场（一个词、一个印象、一个常见说法），按他们会一路追问的问题往下讲（为什么会这样、后来怎么样了、和我们熟悉的哪件事有关），专名和背景第一次出现时用一句话交代清楚。\n\
             - 实拍素材照仓库 AGENTS.md 夜航口播间第 7 步补足，`bun tools/footage.mjs check` 要通过；避开抖音「不用」的素材。\n\
             - {facts}。\n\
             - 发布标题：{titles}\n\
             - 这一轮里要等构建跑完、出了版本再回复，不要留着后台构建先结束。\n",
            product = plan.product,
            template = plan.template,
            voice = if plan.voice.is_empty() { "模板的" } else { &plan.voice },
            facts = plan.facts(),
            titles = titles.join("；"),
            min = plan.min_video_minutes(),
        );
    }
    let queries: Vec<&str> = day.queries.iter().map(|q| q.q.as_str()).collect();
    format!(
        "## 规格（运营计划「{}」，必须照做）\n\n- 模板：照 `{}` 项目的做法做（kit、画幅、配音、配乐都照它），这一条只讲一个点、单独一个片段。\n- {}。\n- 发布标题：{}\n- 目标搜索词：{}\n",
        plan.product,
        plan.template,
        plan.facts(),
        day.title(),
        queries.join("、"),
    )
}

#[cfg(test)]
mod tests {
    use crate::serve::creation::index;
    use crate::serve::ops::routes::tests::{plan_json, serve_with, Srv};
    use crate::serve::ops::{ItemStatus, Ops, PlatformCopy};
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    fn xhs(title: String, desc: String) -> std::collections::BTreeMap<String, PlatformCopy> {
        [("xiaohongshu".to_string(), PlatformCopy { title, desc })].into()
    }

    /// One bp for both: a creation run builds v001 in the project its prompt
    /// names; anything else (the plan agent) just answers.
    fn fake_bp(dir: &std::path::Path) -> String {
        let script = dir.join("bp.sh");
        std::fs::write(&script, format!(r#"#!/bin/sh
prompt=""; cwd=""
while [ $# -gt 0 ]; do case "$1" in -p) prompt="$2"; shift;; --cwd) cwd="$2"; shift;; esac; shift; done
echo "$prompt" | head -1 >> "{d}/calls.txt"
say() {{ printf '%s\n' "$1"; }}
say '{{"type":"session_info","session_id":"S1"}}'
case "$prompt" in
*SLOW*) sleep 1.5; say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n改好了"}}}}';;
*"[App 新建的项目]"*)
  p=$(echo "$prompt" | grep -o 'projects/demo/[a-z0-9-]*' | head -1)
  echo "start $p" >> "{d}/runs.txt"; sleep 0.2
  if grep -q SLOWRUN "$cwd/$p/brief.md" 2>/dev/null; then sleep 1; fi
  if grep -q HANG "$cwd/$p/brief.md" 2>/dev/null; then sleep 30; fi
  if grep -q BACKGROUND "$cwd/$p/brief.md" 2>/dev/null; then
    # Its own process group, like bp's background tool: the run ending does not take it down.
    perl -e 'setpgrp(0, 0); exec @ARGV' sh -c "sleep 3; mkdir -p $cwd/$p/builds/v001; printf '{{}}' > $cwd/$p/builds/v001/manifest.json" >/dev/null 2>&1 &
    sleep 0.5
    say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n渲染中，我稍后再看"}}}}'
    say '{{"type":"agent_end"}}'
    exit 0
  fi
  if grep -q KILLED "$cwd/$p/brief.md" 2>/dev/null; then
    # Replied with its build in the background, which died with the run.
    say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\nBuild running, back later"}}}}'
    say '{{"type":"agent_end"}}'
    exit 0
  fi
  n=$(ls "$cwd/$p/builds" 2>/dev/null | grep -c '^v'); v=$(printf 'v%03d' $((n + 1)))
  if grep -qE 'NOTHINGNEW|REFUSECREATE' "$cwd/$p/brief.md" 2>/dev/null && [ "$n" -gt 0 ]; then
    say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n已经做好了"}}}}'; say '{{"type":"agent_end"}}'; exit 0
  fi
  mkdir -p "$cwd/$p/builds/$v"
  dur=30; draft=false
  if grep -q SHORT "$cwd/$p/brief.md" 2>/dev/null; then dur=300; fi
  if grep -q DRAFT "$cwd/$p/brief.md" 2>/dev/null; then dur=700; draft=true; fi
  printf '{{"created":"c","duration":%s,"draft":%s}}' "$dur" "$draft" > "$cwd/$p/builds/$v/manifest.json"
  echo mp4 > "$cwd/$p/builds/$v/out.mp4"
  echo "end $p" >> "{d}/runs.txt"
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n做好了"}}}}';;
*"[App 发来的意见]"*)
  # Asked to lengthen it: v002 is long enough, unless the brief says it stays short.
  p=$(echo "$prompt" | grep -o 'projects/demo/[a-z0-9-]*' | head -1)
  echo "$prompt" >> "{d}/feedback.txt"
  dur=700; if grep -q STILLSHORT "$cwd/$p/brief.md" 2>/dev/null; then dur=400; fi
  n=$(ls "$cwd/$p/builds" 2>/dev/null | grep -c '^v'); v=$(printf 'v%03d' $((n + 1)))
  if grep -q NOTHINGNEW "$cwd/$p/brief.md" 2>/dev/null; then
    say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n已经做好了"}}}}'; say '{{"type":"agent_end"}}'; exit 0
  fi
  mkdir -p "$cwd/$p/builds/$v"
  printf '{{"created":"c","duration":%s}}' "$dur" > "$cwd/$p/builds/$v/manifest.json"
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@ack 好\n补长了"}}}}';;
*) say '{{"type":"message_update","delta":{{"kind":"text","text":"排好了"}}}}';;
esac
say '{{"type":"agent_end"}}'
"#, d = dir.display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    async fn setup() -> (Srv, tempfile::TempDir) {
        let tmp = tempfile::tempdir().unwrap();
        let s = serve_with(fake_bp(tmp.path())).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        (s, tmp)
    }

    fn write_schedule(ops: &Ops, json: &str) {
        std::fs::write(ops.root().join("operations/bxs/schedule.json"), json).unwrap();
    }

    fn entry(date: &str, title: &str) -> String {
        format!(
            r#"{{"date":"{date}","topic":"收藏导出","title":"{title}","titleWhy":"联想第 2","desc":"正文 #换号","brief":"讲导出收藏，展示导出页","queries":[{{"q":"小红书收藏怎么导出","suggestRank":2,"competition":"低","inTitle":true,"inDesc":true}}]}}"#
        )
    }

    async fn generated(ops: &Ops) {
        for _ in 0..300 {
            if !ops.generating() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("generation never finished");
    }

    #[tokio::test]
    async fn sync_adds_and_updates_but_leaves_confirmed_days_alone() {
        let (s, _t) = setup().await;
        write_schedule(
            &s.ops,
            &format!(
                "[{},{},{}]",
                entry("2026-10-31", "今天的"),
                entry("2026-11-01", "一"),
                entry("2026-11-02", "二")
            ),
        );
        assert_eq!(s.ops.sync_schedule("bxs", "2026-10-31").unwrap(), 2);
        let st = s.ops.state("bxs");
        assert_eq!(
            st.items.keys().collect::<Vec<_>>(),
            ["2026-11-01#1", "2026-11-02#1"]
        );
        let d = &st.items["2026-11-01#1"];
        assert_eq!(
            (d.status, d.title(), d.queries[0].q.as_str()),
            (ItemStatus::Planned, "一", "小红书收藏怎么导出")
        );
        s.ops.with_state("bxs", |st| {
            st.items.get_mut("2026-11-01#1").unwrap().status = ItemStatus::Confirmed
        });
        write_schedule(
            &s.ops,
            &format!(
                "[{},{}]",
                entry("2026-11-01", "改了"),
                entry("2026-11-02", "改了")
            ),
        );
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        let st = s.ops.state("bxs");
        assert_eq!(
            st.items["2026-11-01#1"].title(),
            "一",
            "a confirmed day is the user's"
        );
        assert_eq!(st.items["2026-11-02#1"].title(), "改了");
    }

    fn topic_json() -> serde_json::Value {
        serde_json::json!({"name": "qz", "product": "全占说", "template": "p-x",
            "accounts": [
                {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
            "perDay": 4,
            "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                      "weekend": ["10:30", "15:00", "20:00", "22:00"]},
            "diskMinGb": 1})
    }

    fn topic_entry(date: &str, slot: u32, title: &str) -> String {
        format!(
            r#"{{"date":"{date}","slot":{slot},"category":"真假之谜","topic":"t{slot}","titleWhy":"因为","brief":"b","copy":{{"douyin":{{"title":"{title}","desc":"抖音正文"}},"channels":{{"title":"{title}","desc":"视频号正文"}}}}}}"#
        )
    }

    #[tokio::test]
    async fn schedule_adds_items_per_slot() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        let entries: Vec<String> = ["2026-11-11", "2026-11-14"]
            .iter()
            .flat_map(|d| (1..=4).map(move |n| topic_entry(d, n, "题")))
            .collect();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", entries.join(",")),
        )
        .unwrap();
        assert_eq!(s.ops.sync_schedule("qz", "2026-11-10").unwrap(), 8);
        let st = s.ops.state("qz");
        assert_eq!(st.items.len(), 8);
        let wed: Vec<&str> = (1..=4)
            .map(|n| st.items[&format!("2026-11-11#{n}")].post_at.as_str())
            .collect();
        assert_eq!(
            wed,
            [
                "2026-11-11T12:00",
                "2026-11-11T17:30",
                "2026-11-11T20:00",
                "2026-11-11T21:45"
            ]
        );
        assert_eq!(st.items["2026-11-14#1"].post_at, "2026-11-14T10:30");
        let it = &st.items["2026-11-11#2"];
        assert_eq!(it.category, "真假之谜");
        assert_eq!(it.copy["douyin"].desc, "抖音正文");
        assert_eq!(it.copy["channels"].desc, "视频号正文");
    }

    #[tokio::test]
    async fn after_a_run_today_s_slots_still_to_come_are_taken() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!(
                "[{},{},{},{},{}]",
                topic_entry("2026-11-10", 1, "已经过了"),
                topic_entry("2026-11-10", 2, "傍晚"),
                topic_entry("2026-11-10", 3, "晚上"),
                topic_entry("2026-11-10", 4, "更晚"),
                topic_entry("2026-11-11", 1, "明天")
            ),
        )
        .unwrap();
        let now =
            chrono::NaiveDateTime::parse_from_str("2026-11-10 14:50", "%Y-%m-%d %H:%M").unwrap();
        assert_eq!(s.ops.sync_schedule_at("qz", now).unwrap(), 4);
        let ids: Vec<String> = s.ops.state("qz").items.keys().cloned().collect();
        assert_eq!(
            ids,
            [
                "2026-11-10#2",
                "2026-11-10#3",
                "2026-11-10#4",
                "2026-11-11#1"
            ]
        );
        assert_eq!(
            s.ops.state("qz").items["2026-11-10#2"].post_at,
            "2026-11-10T17:30"
        );
    }

    #[tokio::test]
    async fn schedule_ignores_today_and_past_and_extra_slots() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!(
                "[{},{},{},{}]",
                topic_entry("2026-11-09", 1, "昨天"),
                topic_entry("2026-11-10", 1, "今天"),
                topic_entry("2026-11-11", 5, "第五条"),
                topic_entry("2026-11-11", 1, "明天")
            ),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        let st = s.ops.state("qz");
        assert_eq!(st.items.keys().collect::<Vec<_>>(), ["2026-11-11#1"]);
        assert_eq!(st.items["2026-11-11#1"].title(), "明天");
    }

    #[tokio::test]
    async fn videos_are_made_one_at_a_time_earliest_first() {
        let (s, t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        write_schedule(
            &s.ops,
            &format!(
                "[{},{}]",
                entry("2026-11-11", "一"),
                entry("2026-11-12", "二")
            ),
        );
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!(
                "[{},{}]",
                topic_entry("2026-11-11", 1, "甲"),
                topic_entry("2026-11-12", 1, "乙")
            ),
        )
        .unwrap();
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        let runs = std::fs::read_to_string(t.path().join("runs.txt")).unwrap();
        let lines: Vec<&str> = runs.lines().collect();
        assert_eq!(
            lines,
            [
                "start projects/demo/qz-1111-1",
                "end projects/demo/qz-1111-1",
                "start projects/demo/bxs-1111-1",
                "end projects/demo/bxs-1111-1",
                "start projects/demo/qz-1112-1",
                "end projects/demo/qz-1112-1",
                "start projects/demo/bxs-1112-1",
                "end projects/demo/bxs-1112-1",
            ],
            "one at a time, earliest post first, across topics"
        );
    }

    #[tokio::test]
    async fn a_manual_run_holds_the_queue() {
        let (s, _t) = setup().await;
        let manual = s.ops.root().join("projects/demo/manual");
        std::fs::create_dir_all(&manual).unwrap();
        std::fs::write(manual.join("brief.md"), "# 手动的\n").unwrap();
        s.ops
            .mgr()
            .submit(
                "manual",
                crate::serve::creation::model::RunKind::Feedback,
                "SLOW".into(),
                vec![],
            )
            .await
            .unwrap();
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-11", "一")));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Planned,
            "waits while the user's own run is going"
        );
        for _ in 0..300 {
            if s.ops.mgr().active_run("manual").is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
    }

    fn hot_item(ops: &Ops, date: &str) -> String {
        use crate::serve::ops::Item;
        ops.with_state("bxs", |st| {
            let info = crate::serve::ops::HotInfo {
                found_at: format!("{date}T09:00"),
                ..Default::default()
            };
            let d = Item::hot(date, 1, "热点", info);
            let id = d.id.clone();
            st.items.insert(id.clone(), d);
            id
        })
    }

    async fn hot_made(ops: &Ops) {
        for _ in 0..300 {
            if !ops.hot_generating() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the hot item was never made");
    }

    #[tokio::test]
    async fn a_hot_item_dropped_mid_run_stays_failed() {
        let (s, _t) = setup().await;
        let id = hot_item(&s.ops, "2026-11-11");
        s.ops.with_state("bxs", |st| {
            st.items.get_mut(&id).unwrap().brief = "SLOWRUN".into()
        });
        s.ops.start_hot();
        for _ in 0..200 {
            if s.ops.state("bxs").items[&id].status == ItemStatus::Generating {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // What expire_hot does while the run goes on.
        s.ops.with_state("bxs", |st| {
            let d = st.items.get_mut(&id).unwrap();
            d.status = ItemStatus::Failed;
            d.error = Some("热点过了两个半小时还没发出去，不发了".into());
        });
        hot_made(&s.ops).await;
        let d = &s.ops.state("bxs").items[&id];
        assert_eq!(d.status, ItemStatus::Failed);
        assert!(d.error.as_deref().unwrap_or("").contains("两个半小时"));
    }

    #[tokio::test]
    async fn the_regular_queue_leaves_hot_items_alone() {
        let (s, _t) = setup().await;
        let id = hot_item(&s.ops, "2026-11-11");
        let none = std::collections::HashSet::new();
        assert_eq!(s.ops.next_planned_except(&none, false), None);
        assert_eq!(
            s.ops.next_planned_except(&none, true),
            Some(("bxs".to_string(), id))
        );
    }

    #[tokio::test]
    async fn a_hot_item_is_made_while_the_user_runs_a_project() {
        let (s, _t) = setup().await;
        let manual = s.ops.root().join("projects/demo/manual");
        std::fs::create_dir_all(&manual).unwrap();
        std::fs::write(manual.join("brief.md"), "# 手动的\n").unwrap();
        s.ops
            .mgr()
            .submit(
                "manual",
                crate::serve::creation::model::RunKind::Feedback,
                "SLOW".into(),
                vec![],
            )
            .await
            .unwrap();
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-11", "一")));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        let hot = hot_item(&s.ops, "2026-11-11");
        s.ops.start_generating();
        s.ops.start_hot();
        hot_made(&s.ops).await;
        generated(&s.ops).await;
        let items = s.ops.state("bxs").items;
        assert_eq!(
            items[&hot].status,
            ItemStatus::Review,
            "{:?}",
            items[&hot].error
        );
        assert_eq!(
            items["2026-11-11#1"].status,
            ItemStatus::Planned,
            "the regular one still waits for the user's run"
        );
    }

    #[tokio::test]
    async fn restart_mid_video_resumes() {
        let (s, _t) = setup().await;
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-11", "一")));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.with_state("bxs", |st| {
            let it = st.items.get_mut("2026-11-11#1").unwrap();
            it.status = ItemStatus::Generating;
        });
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
    }

    #[tokio::test]
    async fn a_restart_does_not_pass_off_a_short_draft_as_made() {
        let (s, t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "飞机到底是谁发明的")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        // amux went down while the agent was still lengthening a 4½-minute draft.
        let dir = s.ops.root().join("projects/demo/qz-1111-1");
        std::fs::create_dir_all(dir.join("builds/v001")).unwrap();
        std::fs::write(dir.join("brief.md"), "# 飞机\n").unwrap();
        std::fs::write(
            dir.join("builds/v001/manifest.json"),
            r#"{"created":"c","duration":270,"draft":true}"#,
        )
        .unwrap();
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-11#1").unwrap();
            it.status = ItemStatus::Generating;
            it.project = Some("qz-1111-1".into());
        });
        s.ops.start_generating();
        generated(&s.ops).await;
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap_or_default();
        assert!(
            calls.contains("[App 新建的项目]"),
            "the video is made again, not sent to review as it was: {calls}"
        );
    }

    #[tokio::test]
    async fn the_plans_projects_are_tagged_with_its_product() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "飞机到底是谁发明的")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        let dir = s.ops.root().join("projects/demo/qz-1111-1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("brief.md"), "# 飞机\n").unwrap();
        s.ops.with_state("qz", |st| {
            st.items.get_mut("2026-11-11#1").unwrap().project = Some("qz-1111-1".into());
        });
        s.ops
            .tag_projects(&super::super::load_plan(s.ops.root(), "qz").unwrap());
        s.ops
            .tag_projects(&super::super::load_plan(s.ops.root(), "qz").unwrap());
        assert_eq!(
            s.ops.mgr().record("qz-1111-1").tags,
            vec!["全占说".to_string()]
        );
    }

    #[tokio::test]
    async fn a_plans_videos_are_made_on_its_model() {
        let (s, _t) = setup().await;
        let mut plan = topic_json();
        plan["model"] = "go2/flash".into();
        s.post("/api/ops/plans", plan).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "甲")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.mgr().record("qz-1111-1").model.as_deref(),
            Some("go2/flash")
        );
        // A model the Mac does not offer is refused.
        let mut bad = topic_json();
        bad["model"] = "nope/x".into();
        let r = s
            .http
            .put(format!("{}/api/ops/plans/qz", s.base))
            .bearer_auth("t")
            .json(&bad)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
    }

    #[tokio::test]
    async fn restart_mid_redo_does_not_pass_off_the_old_version() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "飞机到底是谁发明的")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        // v001 is a final, long-enough video the user asked to redo.
        let dir = s.ops.root().join("projects/demo/qz-1111-1");
        std::fs::create_dir_all(dir.join("builds/v001")).unwrap();
        std::fs::write(dir.join("brief.md"), "# 飞机\n").unwrap();
        std::fs::write(
            dir.join("builds/v001/manifest.json"),
            r#"{"created":"c","duration":900}"#,
        )
        .unwrap();
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-11#1").unwrap();
            it.status = ItemStatus::Confirmed;
            it.project = Some("qz-1111-1".into());
            it.confirmed_version = Some("v001".into());
        });
        let redone = s.ops.redo_item("qz", "2026-11-11#1", "补配图").unwrap();
        assert_eq!(redone.redo_from.as_deref(), Some("v001"));
        // amux went down while the redo was being made: nothing new came out.
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-11#1").unwrap();
            it.status = ItemStatus::Generating;
        });
        s.ops.settle_stale("qz");
        let it = s.ops.state("qz").items["2026-11-11#1"].clone();
        assert_eq!(
            it.status,
            ItemStatus::Planned,
            "the old video is not sent to review again"
        );
        assert_eq!(it.confirmed_version, None);
        assert_eq!(it.redo_from.as_deref(), Some("v001"));
    }

    #[tokio::test]
    async fn a_final_built_again_by_hand_goes_to_review() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-13", 2, "沙特是怎么富起来的")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-12").unwrap();
        // The draft came out, its final build did not.
        let dir = s.ops.root().join("projects/demo/qz-1113-2");
        std::fs::create_dir_all(dir.join("builds/v001")).unwrap();
        std::fs::write(dir.join("brief.md"), "# 沙特\n").unwrap();
        std::fs::write(
            dir.join("builds/v001/manifest.json"),
            r#"{"created":"c","duration":900,"draft":true}"#,
        )
        .unwrap();
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-13#2").unwrap();
            it.status = ItemStatus::Failed;
            it.project = Some("qz-1113-2".into());
            it.error = Some(format!(
                "{}error: script \"build\" exited with code 1",
                super::FINAL_FAILED
            ));
        });
        let plan = crate::serve::ops::load_plan(s.ops.root(), "qz").unwrap();
        s.ops.recover_rebuilt(&plan);
        assert_eq!(
            s.ops.state("qz").items["2026-11-13#2"].status,
            ItemStatus::Failed,
            "only the draft so far: still failed"
        );
        // Built again by hand: v002 is the final.
        std::fs::create_dir_all(dir.join("builds/v002")).unwrap();
        std::fs::write(
            dir.join("builds/v002/manifest.json"),
            r#"{"created":"c","duration":900}"#,
        )
        .unwrap();
        s.ops.recover_rebuilt(&plan);
        let it = s.ops.state("qz").items["2026-11-13#2"].clone();
        assert_eq!(it.status, ItemStatus::Review);
        assert_eq!(it.error, None);
    }

    #[tokio::test]
    async fn schedule_avoids_a_slot_a_moved_item_took() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        s.ops.with_state("qz", |st| {
            let mut d = crate::serve::ops::Item::planned("2026-11-10", 4, "moved");
            d.status = ItemStatus::Review;
            d.post_at = "2026-11-11T12:00".into();
            st.items.insert(d.id.clone(), d);
        });
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "新的")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        assert_eq!(
            s.ops.state("qz").items["2026-11-11#1"].post_at,
            "2026-11-11T17:30"
        );
    }

    #[tokio::test]
    async fn schedule_leaves_a_made_video_alone() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "旧题")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        s.ops.with_state("qz", |st| {
            st.items.get_mut("2026-11-11#1").unwrap().status = ItemStatus::Review
        });
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-11", 1, "新题")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        assert_eq!(s.ops.state("qz").items["2026-11-11#1"].title(), "旧题");
    }

    #[tokio::test]
    async fn manual_stop_does_not_trigger_the_missing_build_retry() {
        let (s, _t) = setup().await;
        let e = entry("2026-11-11", "一").replace("讲导出收藏，展示导出页", "HANG");
        write_schedule(&s.ops, &format!("[{e}]"));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.start_generating();
        let project = "bxs-1111-1";
        for _ in 0..200 {
            if s.ops.mgr().stop_run(project, None) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        generated(&s.ops).await;
        assert_eq!(s.ops.mgr().record(project).runs.len(), 1);
        let item = &s.ops.state("bxs").items["2026-11-11#1"];
        assert_eq!(item.error.as_deref(), Some("已停止制作"));
    }

    #[tokio::test]
    async fn a_video_over_its_limit_is_stopped() {
        let (s, _t) = setup().await;
        let mut e = entry("2026-11-11", "一");
        e = e.replace("讲导出收藏，展示导出页", "HANG");
        write_schedule(&s.ops, &format!("[{e}]"));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.start_generating();
        for _ in 0..400 {
            if !s.ops.generating() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!s.ops.generating(), "the queue moved on");
        assert!(
            s.ops.mgr().active_run("bxs-1111-1").is_none(),
            "the run was stopped"
        );
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Failed
        );
    }

    #[tokio::test]
    async fn a_build_left_running_after_the_reply_is_waited_for() {
        let (s, _t) = setup().await;
        let e = entry("2026-11-11", "一").replace("讲导出收藏，展示导出页", "BACKGROUND");
        write_schedule(&s.ops, &format!("[{e}]"));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
    }

    #[tokio::test]
    async fn a_build_that_died_with_its_run_is_asked_for_once_more() {
        let (s, t) = setup().await;
        let e = entry("2026-11-11", "一").replace("讲导出收藏，展示导出页", "KILLED");
        write_schedule(&s.ops, &format!("[{e}]"));
        s.ops.sync_schedule("bxs", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        assert_eq!(
            s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
        let project = "bxs-1111-1";
        let runs = s.ops.mgr().record(project).runs;
        assert_eq!(runs.last().unwrap().api_json()["systemNotice"], "上一轮未出片，已自动重试");
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[App 发来的意见]").count(), 1, "{calls}");
    }

    #[tokio::test]
    async fn a_video_that_came_out_after_its_item_failed_goes_to_review() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-14", 2, "瑞士为何不加入欧盟")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-13").unwrap();
        let dir = s.ops.root().join("projects/demo/qz-1114-2");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("brief.md"), "# 瑞士\n").unwrap();
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-14#2").unwrap();
            it.status = ItemStatus::Failed;
            it.project = Some("qz-1114-2".into());
            it.error = Some("视频没做出来".into());
        });
        let plan = crate::serve::ops::load_plan(s.ops.root(), "qz").unwrap();
        s.ops.recover_rebuilt(&plan);
        assert_eq!(
            s.ops.state("qz").items["2026-11-14#2"].status,
            ItemStatus::Failed
        );
        // Its build went on outside the run and finished.
        std::fs::create_dir_all(dir.join("builds/v001")).unwrap();
        std::fs::write(
            dir.join("builds/v001/manifest.json"),
            r#"{"created":"c","duration":900}"#,
        )
        .unwrap();
        s.ops.recover_rebuilt(&plan);
        let it = s.ops.state("qz").items["2026-11-14#2"].clone();
        assert_eq!(it.status, ItemStatus::Review);
        assert_eq!(it.error, None);
    }

    #[tokio::test]
    async fn a_failed_redo_does_not_come_back_on_the_old_video() {
        let (s, _t) = setup().await;
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{}]", topic_entry("2026-11-14", 2, "瑞士")),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-13").unwrap();
        let dir = s.ops.root().join("projects/demo/qz-1114-2");
        std::fs::create_dir_all(dir.join("builds/v001")).unwrap();
        std::fs::write(dir.join("brief.md"), "# 瑞士\n").unwrap();
        std::fs::write(
            dir.join("builds/v001/manifest.json"),
            r#"{"created":"c","duration":900}"#,
        )
        .unwrap();
        s.ops.with_state("qz", |st| {
            let it = st.items.get_mut("2026-11-14#2").unwrap();
            it.status = ItemStatus::Failed;
            it.project = Some("qz-1114-2".into());
            it.redo_from = Some("v001".into());
            it.error = Some("这一轮没有出新版本".into());
        });
        let plan = crate::serve::ops::load_plan(s.ops.root(), "qz").unwrap();
        s.ops.recover_rebuilt(&plan);
        assert_eq!(
            s.ops.state("qz").items["2026-11-14#2"].status,
            ItemStatus::Failed
        );
    }

    #[test]
    fn a_failed_build_keeps_its_error_not_bun_s_banner() {
        let out = "rendering 11 segments\nError: ffmpeg exited 1: No space left on device\n    at render (lib/render.mjs:88)\n\nBun v1.3.14 (macOS arm64)\nerror: script \"build\" exited with code 1\n";
        let e = super::build_error(out);
        assert!(e.contains("No space left on device"), "{e}");
        assert!(!e.contains("Bun v1.3.14"), "{e}");
    }

    fn quanzhanshuo() -> super::PlanConfig {
        let mut plan: super::PlanConfig = serde_json::from_value(topic_json()).unwrap();
        plan.name = "quanzhanshuo".into();
        plan
    }

    #[test]
    fn ordinary_topics_follow_their_template_for_long_and_short_videos() {
        let mut plan: crate::serve::ops::PlanConfig = serde_json::from_value(topic_json()).unwrap();
        plan.voice = "清亮".into();
        plan.min_minutes = 4;
        plan.short_slots.weekday = vec!["17:30".into()];
        let long = crate::serve::ops::Item::planned("2026-11-18", 1, "烘焙");
        let short = crate::serve::ops::Item::planned("2026-11-18", 2, "早餐");
        let spec = super::video_spec(&plan, &long);
        let clip = super::video_spec(&plan, &short);
        for text in [&spec, &clip] {
            assert!(text.contains("p-x") && text.contains("清亮"), "{text}");
            for rule in [
                "夜航口播间",
                "kits/quanzhanshuo",
                "night-talk",
                "10–20",
                "3:4",
                "场景冷开场",
                "中国观众",
                "早间",
                "主页看完整版",
            ] {
                assert!(!text.contains(rule), "inherited {rule}");
            }
        }
        assert!(spec.contains("不少于 4 分钟"), "{spec}");
        assert!(
            clip.contains("1–3 分钟") && !clip.contains("不少于"),
            "{clip}"
        );
        let ask = super::lengthen_request(&plan, 30.0);
        assert!(
            ask.contains("不少于 4 分钟") && !ask.contains("章节"),
            "{ask}"
        );
        assert!(super::lengthen_request(&quanzhanshuo(), 30.0).contains("10–20 分钟"));
    }

    #[test]
    fn a_short_slot_video_is_a_short_with_no_ten_minute_floor() {
        let mut plan = quanzhanshuo();
        plan.per_day = 5;
        plan.slots.weekday.insert(0, "08:00".into());
        plan.slots.weekend.insert(0, "08:30".into());
        plan.short_slots.weekday = vec!["08:00".into()];
        plan.short_slots.weekend = vec!["08:30".into()];
        let short = crate::serve::ops::Item::planned("2026-11-18", 1, "通古斯");
        let spec = super::video_spec(&plan, &short);
        assert!(
            spec.contains("短视频") && spec.contains("1–3 分钟"),
            "{spec}"
        );
        assert!(
            !spec.contains("10–20") && !spec.contains("不少于 10 分钟"),
            "{spec}"
        );
        assert_eq!(super::floor_seconds(&plan, &short), 0.0);
        let long = crate::serve::ops::Item::planned("2026-11-18", 2, "柏林墙");
        assert!(super::video_spec(&plan, &long).contains("10–20 分钟"));
        assert_eq!(super::floor_seconds(&plan, &long), 600.0);
    }

    #[test]
    fn a_long_video_takes_its_fixed_look_from_the_kit_not_the_last_episode() {
        let plan = quanzhanshuo();
        let long = crate::serve::ops::Item::planned("2026-11-18", 2, "柏林墙");
        let spec = super::video_spec(&plan, &long);
        assert!(
            spec.contains("kits/quanzhanshuo") && spec.contains("makeCover"),
            "{spec}"
        );
        assert!(!spec.contains("`shared/` 拷来起步"), "{spec}");
    }

    #[test]
    fn a_long_video_opens_cold_without_a_contents_list() {
        let plan = quanzhanshuo();
        let long = crate::serve::ops::Item::planned("2026-11-18", 2, "柏林墙");
        let spec = super::video_spec(&plan, &long);
        assert!(
            spec.contains("场景冷开场") && spec.contains("目录"),
            "{spec}"
        );
        assert!(
            spec.contains("title(标题, 副标题)") && !spec.contains("固定「全占说」"),
            "{spec}"
        );
    }

    #[test]
    fn a_topic_with_its_own_method_gets_that_method_in_the_brief() {
        let mut plan: crate::serve::ops::PlanConfig = serde_json::from_value(topic_json()).unwrap();
        plan.method = "照双语字幕模板做儿童对话，1–3 分钟".into();
        plan.min_minutes = 1;
        let it = crate::serve::ops::Item::planned("2026-11-15", 1, "打招呼");
        let spec = super::video_spec(&plan, &it);
        assert!(
            spec.contains("照双语字幕模板做儿童对话，1–3 分钟"),
            "{spec}"
        );
        assert!(spec.contains("不少于 1 分钟"), "{spec}");
        assert!(spec.contains("不要留着后台构建"), "{spec}");
        assert!(
            !spec.contains("夜航口播间") && !spec.contains("10–20"),
            "{spec}"
        );
        let ask = super::lengthen_request(&plan, 30.0);
        assert!(!ask.contains("20 分钟") && !ask.contains("章节"), "{ask}");
    }

    #[test]
    fn a_topic_video_follows_its_template_s_length_and_finishes_its_build() {
        let plan = quanzhanshuo();
        let mut it = crate::serve::ops::Item::planned("2026-11-11", 1, "柏林墙");
        it.copy.insert(
            "douyin".into(),
            PlatformCopy {
                title: "柏林墙为什么一夜倒了".into(),
                desc: String::new(),
            },
        );
        let spec = super::video_spec(&plan, &it);
        assert!(!spec.contains("单独一个片段"), "{spec}");
        assert!(
            spec.contains("夜航口播间") && spec.contains("第 8 节") && spec.contains("10–20 分钟"),
            "{spec}"
        );
        assert!(
            spec.contains("3:4") && spec.contains("bed` 写 -6"),
            "{spec}"
        );
        assert!(spec.contains("等构建跑完"), "{spec}");
        assert!(spec.contains("不少于 10 分钟"), "{spec}");
        assert!(spec.contains("中国观众"), "{spec}");
        assert!(spec.contains("墙上的画") && spec.contains("书架"), "{spec}");
    }

    /// A topic item whose brief steers the fake bp (SHORT: 5 minutes, DRAFT:
    /// a draft build) and the repo's fake `bun run build` (FINALFAIL fails).
    async fn short_topic_video(mark: &str) -> (Srv, tempfile::TempDir) {
        let (s, t) = setup().await;
        let root = s.ops.root();
        std::fs::write(
            root.join("package.json"),
            r#"{"scripts":{"build":"sh final.sh"}}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("final.sh"),
            r#"d="projects/demo/$1"
grep -q FINALFAIL "$d/brief.md" && { echo "render failed: out of disk"; exit 1; }
n=$(ls "$d/builds" | grep -c '^v'); v=$(printf 'v%03d' $((n + 1)))
mkdir -p "$d/builds/$v"
printf '{"created":"c","duration":700,"draft":false,"note":"%s"}' "$3" > "$d/builds/$v/manifest.json"
echo mp4 > "$d/builds/$v/out.mp4"
"#,
        )
        .unwrap();
        // The picture check: a QCBAD video has an empty screen until it is fixed once (v003 on).
        std::fs::create_dir_all(root.join("tools")).unwrap();
        std::fs::write(
            root.join("tools/qc.mjs"),
            r#"const d = `projects/demo/${process.argv[2]}`;
const fs = require('fs');
const bad = fs.readFileSync(`${d}/brief.md`, 'utf8').includes('QCBAD');
const n = fs.readdirSync(`${d}/builds`).filter((v) => v.startsWith('v')).length;
fs.appendFileSync('qc-calls.txt', `${n}\n`);
if (bad && n < 3) { console.log('空画面 4.8 秒：4:19.4（04-japan 第 30.8 秒）'); process.exit(1); }
"#,
        )
        .unwrap();
        std::fs::write(
            root.join("tools/copy-qc.mjs"),
            r#"require('fs').appendFileSync('copy-calls.txt', process.argv.slice(2).join(' ') + '\n');"#,
        )
        .unwrap();
        s.post("/api/ops/plans", topic_json()).send().await.unwrap();
        let e = topic_entry("2026-11-11", 1, "柏林墙为什么一夜倒了")
            .replace(r#""brief":"b""#, &format!(r#""brief":"{mark}""#));
        std::fs::write(
            s.ops.root().join("operations/qz/schedule.json"),
            format!("[{e}]"),
        )
        .unwrap();
        s.ops.sync_schedule("qz", "2026-11-10").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        (s, t)
    }

    #[tokio::test]
    async fn a_topic_video_under_ten_minutes_is_sent_back_once_to_be_lengthened() {
        let (s, t) = short_topic_video("SHORT").await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Review, "{:?}", it.error);
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[App 发来的意见]").count(), 1, "{calls}");
    }

    #[tokio::test]
    async fn a_draft_video_gets_its_final_build_before_review() {
        let (s, _t) = short_topic_video("DRAFT").await;
        let it = s.ops.state("qz").items["2026-11-11#1"].clone();
        assert_eq!(it.status, ItemStatus::Review, "{:?}", it.error);
        let p = index::find_project(s.ops.root(), "qz-1111-1").unwrap();
        let v = index::versions(&p.dir).pop().unwrap();
        assert_eq!(v.version, "v002", "the final build is the newest version");
        assert!(!v.draft);
        assert_eq!(s.ops.latest_version(&it).as_deref(), Some("v002"));
    }

    #[tokio::test]
    async fn a_video_that_fails_the_picture_check_is_sent_back_once_with_what_was_found() {
        let (s, t) = short_topic_video("DRAFT QCBAD").await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Review, "{:?}", it.error);
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[App 发来的意见]").count(), 1, "{calls}");
        let checks = std::fs::read_to_string(s.ops.root().join("qc-calls.txt")).unwrap();
        assert_eq!(
            checks.lines().count(),
            2,
            "checked, then checked the fix: {checks}"
        );
    }

    #[tokio::test]
    async fn a_made_video_gets_its_copy_scored() {
        let (s, _t) = short_topic_video("DRAFT").await;
        let calls = std::fs::read_to_string(s.ops.root().join("copy-calls.txt")).unwrap();
        assert_eq!(calls.trim(), "qz-1111-1 --judge");
    }

    #[tokio::test]
    async fn a_video_that_passes_the_picture_check_goes_straight_to_review() {
        let (s, t) = short_topic_video("DRAFT").await;
        assert_eq!(
            s.ops.state("qz").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[App 发来的意见]").count(), 0, "{calls}");
    }

    #[tokio::test]
    async fn a_final_build_that_fails_says_why() {
        let (s, _t) = short_topic_video("DRAFT FINALFAIL").await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Failed);
        let why = it.error.clone().unwrap_or_default();
        assert!(
            why.contains("正式版") && why.contains("out of disk"),
            "{why}"
        );
    }

    #[tokio::test]
    async fn a_redo_carries_its_reason_and_must_make_a_new_version() {
        let (s, _t) = short_topic_video("DRAFT").await;
        assert_eq!(
            s.ops.state("qz").items["2026-11-11#1"].status,
            ItemStatus::Review
        );
        s.ops
            .redo_item("qz", "2026-11-11#1", "墙上的画按这期主题重画")
            .unwrap();
        generated(&s.ops).await;
        let it = s.ops.state("qz").items["2026-11-11#1"].clone();
        assert_eq!(it.status, ItemStatus::Review, "{:?}", it.error);
        assert_eq!(
            s.ops.latest_version(&it).as_deref(),
            Some("v003"),
            "made again (asked as a change, it comes out final)"
        );
        let brief =
            std::fs::read_to_string(s.ops.root().join("projects/demo/qz-1111-1/brief.md")).unwrap();
        assert!(brief.contains("墙上的画按这期主题重画"), "{brief}");
    }

    #[tokio::test]
    async fn a_run_that_makes_no_new_version_is_not_passed_off_as_made() {
        let (s, _t) = short_topic_video("DRAFT NOTHINGNEW").await;
        s.ops.redo_item("qz", "2026-11-11#1", "").unwrap();
        generated(&s.ops).await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Failed);
        assert!(
            it.error.as_deref().unwrap_or("").contains("新版本"),
            "{:?}",
            it.error
        );
    }

    #[tokio::test]
    async fn a_redo_asks_for_a_new_version_of_the_made_video_with_what_to_change() {
        // Asked to create a project that already has a video, the agent sees nothing to do.
        let (s, t) = short_topic_video("DRAFT REFUSECREATE").await;
        s.ops
            .redo_item("qz", "2026-11-11#1", "改成曼波配音")
            .unwrap();
        generated(&s.ops).await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Review, "{:?}", it.error);
        let asked = std::fs::read_to_string(t.path().join("feedback.txt")).unwrap();
        assert!(
            asked.contains("重做") && asked.contains("改成曼波配音") && asked.contains("v002"),
            "{asked}"
        );
    }

    #[tokio::test]
    async fn a_topic_video_still_short_after_lengthening_fails_with_its_length() {
        let (s, _t) = short_topic_video("STILLSHORT").await;
        let it = &s.ops.state("qz").items["2026-11-11#1"];
        assert_eq!(it.status, ItemStatus::Failed);
        let why = it.error.clone().unwrap_or_default();
        assert!(
            why.contains("6 分 40 秒") && why.contains("10 分钟"),
            "{why}"
        );
    }

    #[tokio::test]
    async fn a_malformed_schedule_is_reported_in_the_chat() {
        let (s, _t) = setup().await;
        write_schedule(&s.ops, "{oops");
        assert!(s.ops.sync_schedule("bxs", "2026-10-31").is_err());
        let st = s.ops.state("bxs");
        assert!(st
            .messages
            .last()
            .unwrap()
            .text
            .contains("schedule.json 读不了"));
    }

    #[tokio::test]
    async fn each_day_becomes_a_project_one_after_another() {
        let (s, t) = setup().await;
        write_schedule(
            &s.ops,
            &format!(
                "[{},{}]",
                entry("2026-11-01", "一"),
                entry("2026-11-02", "二")
            ),
        );
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        let st = s.ops.state("bxs");
        for (date, project) in [("2026-11-01", "bxs-1101-1"), ("2026-11-02", "bxs-1102-1")] {
            let d = &st.items[&format!("{date}#1")];
            assert_eq!(d.project.as_deref(), Some(project));
            assert_eq!(s.ops.effective_status(d), ItemStatus::Review, "{date}");
            let brief = std::fs::read_to_string(
                s.ops
                    .root()
                    .join(format!("projects/demo/{project}/brief.md")),
            )
            .unwrap();
            assert!(
                brief.contains("讲导出收藏")
                    && brief.contains("bxs-shorts")
                    && brief.contains("小红书收藏怎么导出"),
                "{brief}"
            );
        }
        let calls = std::fs::read_to_string(t.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[App 新建的项目]").count(), 2);
    }

    #[tokio::test]
    async fn confirming_pins_a_version_and_a_new_one_reopens_review() {
        let (s, _t) = setup().await;
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-01", "一")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        assert!(s
            .ops
            .confirm_item(
                "bxs",
                "2026-11-01#1",
                "v001",
                xhs("字".repeat(21), "正文".into())
            )
            .is_err());
        let d = s
            .ops
            .confirm_item(
                "bxs",
                "2026-11-01#1",
                "v001",
                xhs("改过的标题".into(), "正文".into()),
            )
            .unwrap();
        assert_eq!(s.ops.effective_status(&d), ItemStatus::Confirmed);
        assert_eq!(d.title(), "改过的标题");
        let v2 = s.ops.root().join("projects/demo/bxs-1101-1/builds/v002");
        std::fs::create_dir_all(&v2).unwrap();
        std::fs::write(v2.join("manifest.json"), "{}").unwrap();
        let d = s.ops.state("bxs").items["2026-11-01#1"].clone();
        assert_eq!(s.ops.effective_status(&d), ItemStatus::Review);
        assert_eq!(s.ops.item_json(&d)["latestVersion"], "v002");
        let plan = crate::serve::ops::load_plan(s.ops.root(), "bxs").unwrap();
        let summary = s.ops.summary(&plan);
        assert_eq!(summary["items"][0], s.ops.item_json(&d));
        assert_eq!(summary["items"][0]["status"], "review");
        let j = s.ops.item_for_project("bxs-1101-1").unwrap();
        assert_eq!(j["plan"], "bxs");
        assert_eq!(j["date"], "2026-11-01");
        assert_eq!(j["status"], "review");
        assert_eq!(j["postAt"], "20:00");
        assert_eq!(j["nickname"], "全能薯薯");
    }

    #[tokio::test]
    async fn dates_are_normalised_bounded_and_dropped_when_unscheduled() {
        let (s, _t) = setup().await;
        let mut many: Vec<String> = vec![entry("2026-11-5", "补零")];
        many.push(entry("2027-03-01", "太远"));
        for d in 1..=20 {
            many.push(entry(&format!("2026-11-{d:02}"), "x"));
        }
        write_schedule(&s.ops, &format!("[{}]", many.join(",")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        let st = s.ops.state("bxs");
        assert!(st.items.contains_key("2026-11-05#1"));
        assert!(!st.items.contains_key("2026-11-5#1"));
        assert!(!st.items.contains_key("2027-03-01#1"), "too far ahead");
        assert!(
            st.items.values().all(|d| d.date.as_str() <= "2026-11-14"),
            "two weeks at most"
        );
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-02", "only")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        let st = s.ops.state("bxs");
        assert_eq!(
            st.items.keys().collect::<Vec<_>>(),
            ["2026-11-02#1"],
            "planned days no longer scheduled go"
        );
    }

    #[tokio::test]
    async fn a_plan_made_a_month_ahead_takes_dates_that_far_out() {
        let (s, _t) = setup().await;
        let mut p = crate::serve::ops::load_plan(s.ops.root(), "bxs").unwrap();
        p.plan_ahead = 32;
        crate::serve::ops::save_plan(s.ops.root(), &p).unwrap();
        let many: Vec<String> = ["2026-11-01", "2026-12-01", "2026-12-02", "2026-12-20"]
            .iter()
            .map(|d| entry(d, "x"))
            .collect();
        write_schedule(&s.ops, &format!("[{}]", many.join(",")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        let st = s.ops.state("bxs");
        assert!(st.items.contains_key("2026-12-01#1"));
        assert!(st.items.contains_key("2026-12-02#1"), "32 days ahead");
        assert!(!st.items.contains_key("2026-12-20#1"), "not past the month");
    }

    #[tokio::test]
    async fn a_plan_with_parallel_makers_makes_several_videos_at_once() {
        let (s, t) = setup().await;
        let mut p = crate::serve::ops::load_plan(s.ops.root(), "bxs").unwrap();
        p.parallel = 3;
        crate::serve::ops::save_plan(s.ops.root(), &p).unwrap();
        let many: Vec<String> = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]
            .iter()
            .map(|d| entry(d, "x").replace("讲导出收藏，展示导出页", "SLOWRUN 讲导出收藏"))
            .collect();
        write_schedule(&s.ops, &format!("[{}]", many.join(",")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        let runs = std::fs::read_to_string(t.path().join("runs.txt")).unwrap();
        let lines: Vec<&str> = runs.lines().collect();
        let first_end = lines.iter().position(|l| l.starts_with("end")).unwrap();
        assert_eq!(first_end, 3, "three started before any ended:\n{runs}");
        assert_eq!(lines.iter().filter(|l| l.starts_with("start")).count(), 4);
        let st = s.ops.state("bxs");
        assert!(st
            .items
            .values()
            .all(|d| d.status != ItemStatus::Planned && d.status != ItemStatus::Generating));
    }

    #[tokio::test]
    async fn generation_stops_when_the_plan_is_gone() {
        let (s, _t) = setup().await;
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-01", "一")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        std::fs::remove_file(s.ops.root().join("operations/bxs/plan.toml")).unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
    }

    #[tokio::test]
    async fn confirm_route_checks_the_version() {
        let (s, _t) = setup().await;
        write_schedule(&s.ops, &format!("[{}]", entry("2026-11-01", "一")));
        s.ops.sync_schedule("bxs", "2026-10-31").unwrap();
        s.ops.start_generating();
        generated(&s.ops).await;
        let r = s
            .post(
                "/api/ops/plans/bxs/items/2026-11-01%231/confirm",
                serde_json::json!({"version": "v009", "copy": {}}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let r = s
            .post(
                "/api/ops/plans/bxs/items/2026-11-01%231/confirm",
                serde_json::json!({"version": "v001", "copy": {"xiaohongshu": {"title": "标题", "desc": "正文"}}}),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        let v: serde_json::Value = r.json().await.unwrap();
        assert_eq!(v["item"]["status"], "confirmed");
    }
}

#[cfg(test)]
mod tick_tests {
    use crate::serve::creation::model::PubStatus;
    use crate::serve::creation::shushu::fake::{fake, text};
    use crate::serve::ops::routes::tests::{plan_json, serve_full, Srv};
    use crate::serve::ops::{Item, ItemStatus, PlatformCopy};
    use chrono::TimeZone;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    fn xhs(title: String, desc: String) -> std::collections::BTreeMap<String, PlatformCopy> {
        [("xiaohongshu".to_string(), PlatformCopy { title, desc })].into()
    }

    struct Fx {
        s: Srv,
        dir: tempfile::TempDir,
        notes: Arc<Mutex<Vec<serde_json::Value>>>,
        sent: Arc<Mutex<Vec<String>>>,
    }

    fn fake_bp(dir: &std::path::Path) -> String {
        let script = dir.join("bp.sh");
        std::fs::write(&script, format!(r#"#!/bin/sh
prompt=""
while [ $# -gt 0 ]; do case "$1" in -p) prompt="$2"; shift;; esac; shift; done
echo "$prompt" | head -1 >> "{d}/calls.txt"
say() {{ printf '%s\n' "$1"; }}
say '{{"type":"session_info","session_id":"S1"}}'
case "$prompt" in
*"[App 确认发布到小红书]"*)
  say '{{"type":"tool_execution_start","id":"t1","name":"shushu__xhs_publish_note","args":{{}}}}'
  say '{{"type":"tool_execution_end","id":"t1","name":"shushu__xhs_publish_note","output":"ok","is_error":false}}'
  say '{{"type":"message_update","delta":{{"kind":"text","text":"@@published n8\n"}}}}';;
*) say '{{"type":"message_update","delta":{{"kind":"text","text":"功课做完"}}}}';;
esac
say '{{"type":"agent_end"}}'
"#, d = dir.display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    async fn setup() -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let notes: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
        let seen = notes.clone();
        let (url, _) = fake(move |name, args| match name {
            "xhs_list_notes" => text(json!({"posts": seen.lock().unwrap().clone()})),
            // 运营 now posts through the tool directly; the list still decides.
            "check_session" => text(json!([{
                "accountId": args["accountId"].as_str().unwrap_or(""),
                "platform": "xiaohongshu",
                "nickname": "n",
                "status": "ok",
                "statusLabel": "有效"
            }])),
            "xhs_publish_note" => text(json!({"noteId": "n8"})),
            _ => text(json!([])),
        })
        .await;
        let sent: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let notifier: crate::serve::creation::runner::Notifier =
            Arc::new(move |_t: &str, body: &str, _p: &str| {
                log.lock().unwrap().push(body.to_string())
            });
        let s = serve_full(fake_bp(dir.path()), Some(url), notifier).await;
        s.post("/api/ops/plans", plan_json()).send().await.unwrap();
        Fx {
            s,
            dir,
            notes,
            sent,
        }
    }

    /// A day with a made video (v001), in `status`.
    fn ready_day(fx: &Fx, date: &str, status: ItemStatus) {
        let project = format!("bxs-{}", date[5..].replace('-', ""));
        let v1 =
            fx.s.ops
                .root()
                .join(format!("projects/demo/{project}/builds/v001"));
        std::fs::create_dir_all(&v1).unwrap();
        std::fs::write(v1.join("manifest.json"), r#"{"created":"c","duration":30}"#).unwrap();
        std::fs::write(v1.join("out.mp4"), "mp4").unwrap();
        fx.s.ops.with_state("bxs", |st| {
            let mut d = Item::planned(date, 1, "收藏导出");
            d.post_at = format!("{date}T20:00");
            d.project = Some(project);
            d.copy.insert(
                "xiaohongshu".into(),
                PlatformCopy {
                    title: "运营标题".into(),
                    desc: "正文".into(),
                },
            );
            d.status = status;
            if status == ItemStatus::Confirmed {
                d.confirmed_version = Some("v001".into());
            }
            st.items.insert(d.id.clone(), d);
        });
    }

    fn at(h: u32, m: u32) -> chrono::DateTime<chrono::Local> {
        chrono::Local
            .with_ymd_and_hms(2026, 11, 1, h, m, 0)
            .unwrap()
    }

    fn day(fx: &Fx) -> Item {
        fx.s.ops.state("bxs").items["2026-11-01#1"].clone()
    }

    async fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..300 {
            if f() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timed out waiting for {what}");
    }

    #[tokio::test]
    async fn low_disk_holds_the_queue_and_warns_once() {
        let fx = setup().await;
        let toml = fx.s.ops.root().join("operations/bxs/plan.toml");
        let text = std::fs::read_to_string(&toml).unwrap();
        std::fs::write(
            &toml,
            text.replace("diskMinGb = 1", "diskMinGb = 4000000000"),
        )
        .unwrap();
        fx.s.ops.with_state("bxs", |st| {
            let mut d = Item::planned("2026-11-11", 1, "导出");
            d.post_at = "2026-11-11T20:00".into();
            st.items.insert(d.id.clone(), d);
        });
        for _ in 0..2 {
            fx.s.ops.start_generating();
            until("queue stopped", || !fx.s.ops.generating()).await;
        }
        assert_eq!(
            fx.s.ops.state("bxs").items["2026-11-11#1"].status,
            ItemStatus::Planned
        );
        let told = fx
            .sent
            .lock()
            .unwrap()
            .iter()
            .filter(|b| b.contains("磁盘"))
            .count();
        assert_eq!(told, 1, "told once a day");
    }

    #[tokio::test]
    async fn a_confirmed_day_posts_once_at_its_time() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Confirmed);
        fx.notes.lock().unwrap().push(json!({"id": "n8", "title": "运营标题", "visibility": "public",
            "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.xiaohongshu.com/explore/n8"}));
        fx.s.ops.tick(at(19, 59)).await;
        assert_eq!(
            day(&fx).status,
            ItemStatus::Confirmed,
            "not before its time"
        );
        fx.s.ops.tick(at(20, 5)).await;
        fx.s.ops.tick(at(20, 6)).await;
        until("posted", || {
            fx.s.ops.state("bxs").items["2026-11-01#1"].status == ItemStatus::Posted
        })
        .await;
        let pubs = fx.s.ops.mgr().record("bxs-1101").publications;
        assert_eq!(pubs.len(), 1, "posted once");
        assert!(pubs[0].public);
        assert_eq!(pubs[0].status, PubStatus::Published);
        assert_eq!(
            day(&fx).posts["xiaohongshu"].url.as_deref(),
            Some("https://www.xiaohongshu.com/explore/n8")
        );
    }

    #[tokio::test]
    async fn a_newer_version_after_confirming_does_not_post() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Confirmed);
        let v2 = fx.s.ops.root().join("projects/demo/bxs-1101/builds/v002");
        std::fs::create_dir_all(&v2).unwrap();
        std::fs::write(v2.join("manifest.json"), "{}").unwrap();
        fx.s.ops.tick(at(20, 5)).await;
        assert!(fx.s.ops.mgr().record("bxs-1101").publications.is_empty());
    }

    #[tokio::test]
    async fn a_late_tick_moves_it_to_the_next_free_slot() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Confirmed);
        fx.s.ops.tick(at(21, 30)).await;
        assert!(fx.s.ops.mgr().record("bxs-1101").publications.is_empty());
        assert_eq!(day(&fx).post_at, "2026-11-02T20:00");
        assert_eq!(day(&fx).status, ItemStatus::Confirmed);
    }

    #[tokio::test]
    async fn an_unreviewed_item_moves_to_the_next_slot_and_is_told_once() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Review);
        fx.s.ops.tick(at(20, 5)).await;
        fx.s.ops.tick(at(21, 5)).await;
        let told = fx
            .sent
            .lock()
            .unwrap()
            .iter()
            .filter(|b| b.contains("顺延"))
            .count();
        assert_eq!(told, 1);
        assert_eq!(day(&fx).post_at, "2026-11-02T20:00");
        assert_eq!(day(&fx).status, ItemStatus::Review);
        assert!(fx.s.ops.mgr().record("bxs-1101").publications.is_empty());
    }

    #[tokio::test]
    async fn metrics_and_the_daily_work_happen_once_a_day() {
        let fx = setup().await;
        fx.notes
            .lock()
            .unwrap()
            .push(json!({"id": "n1", "title": "旧的", "visibility": "public",
            "publishedAt": "2026-10-30T12:00:00Z", "metrics": {"views": 1200}}));
        fx.s.ops.tick(at(20, 5)).await;
        let metrics =
            fx.s.ops
                .root()
                .join("operations/bxs/metrics/2026-11-01-xiaohongshu.json");
        until("metrics", || metrics.exists()).await;
        assert!(std::fs::read_to_string(&metrics).unwrap().contains("1200"));
        until("duty", || {
            !fx.s.ops.agent_busy("bxs") && fx.s.ops.state("bxs").last_duty.is_some()
        })
        .await;
        fx.s.ops.tick(at(21, 5)).await;
        until("idle", || !fx.s.ops.agent_busy("bxs")).await;
        let calls = std::fs::read_to_string(fx.dir.path().join("calls.txt")).unwrap();
        assert_eq!(calls.matches("[运营计划 bxs]").count(), 1, "{calls}");
    }

    // ---- review fixes ----

    #[tokio::test]
    async fn an_unclear_post_cannot_be_confirmed_again() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Confirmed);
        // Nothing turns up on Xiaohongshu: the outcome is unknown.
        fx.s.ops.tick(at(20, 5)).await;
        until("unclear", || {
            fx.s.ops.state("bxs").items["2026-11-01#1"].status == ItemStatus::Unclear
        })
        .await;
        let r = fx.s.ops.confirm_item(
            "bxs",
            "2026-11-01#1",
            "v001",
            xhs("运营标题".into(), "正文".into()),
        );
        assert!(r.is_err(), "an unclear day is never confirmed again");
        // Nor can its publication be re-posted from the project chat.
        let id = day(&fx).posts["xiaohongshu"].publication.clone().unwrap();
        assert!(fx
            .s
            .ops
            .mgr()
            .confirm_publish("bxs-1101", &id, "运营标题".into(), "正文".into(), None)
            .await
            .is_err());
        // If it turns up later, the day follows.
        fx.notes.lock().unwrap().push(json!({"id": "n8", "title": "运营标题", "visibility": "public",
            "publishedAt": chrono::Utc::now().to_rfc3339(), "url": "https://www.xiaohongshu.com/explore/n8"}));
        fx.s.ops
            .mgr()
            .verify_publication("bxs-1101", &id)
            .await
            .unwrap();
        fx.s.ops.tick(at(21, 5)).await;
        assert_eq!(day(&fx).status, ItemStatus::Posted);
    }

    #[tokio::test]
    async fn an_unclear_post_can_be_retried_once_it_is_not_found() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Confirmed);
        fx.s.ops.tick(at(20, 5)).await;
        until("unclear", || {
            fx.s.ops.state("bxs").items["2026-11-01#1"].status == ItemStatus::Unclear
        })
        .await;
        let it =
            fx.s.ops
                .retry_item_platform("bxs", "2026-11-01#1", "xiaohongshu")
                .await
                .unwrap();
        assert_eq!(it.posts["xiaohongshu"].status, ItemStatus::Planned);
        assert_eq!(it.status, ItemStatus::Posting);
    }

    #[tokio::test]
    async fn confirming_after_its_time_moves_it_to_the_next_free_slot() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Review);
        fx.s.ops
            .confirm_and_schedule(
                "bxs",
                "2026-11-01#1",
                "v001",
                xhs("运营标题".into(), "正文".into()),
                at(22, 10),
            )
            .unwrap();
        assert!(fx.s.ops.mgr().record("bxs-1101").publications.is_empty());
        assert_eq!(day(&fx).post_at, "2026-11-02T20:00");
        assert_eq!(day(&fx).status, ItemStatus::Confirmed);
    }

    #[tokio::test]
    async fn an_item_missed_overnight_goes_out_at_the_next_slot() {
        let fx = setup().await;
        ready_day(&fx, "2026-10-31", ItemStatus::Confirmed);
        let morning = chrono::Local
            .with_ymd_and_hms(2026, 11, 1, 8, 0, 0)
            .unwrap();
        fx.s.ops.tick(morning).await;
        fx.s.ops.tick(morning).await;
        let it = fx.s.ops.state("bxs").items["2026-10-31#1"].clone();
        assert_eq!(it.status, ItemStatus::Confirmed);
        assert_eq!(it.post_at, "2026-11-01T20:00");
        assert!(fx.s.ops.mgr().record("bxs-1031").publications.is_empty());
    }

    #[tokio::test]
    async fn a_confirmed_day_posts_to_the_account_it_was_confirmed_for() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Review);
        fx.s.ops
            .confirm_item(
                "bxs",
                "2026-11-01#1",
                "v001",
                xhs("运营标题".into(), "正文".into()),
            )
            .unwrap();
        let toml = fx.s.ops.root().join("operations/bxs/plan.toml");
        let changed = std::fs::read_to_string(&toml)
            .unwrap()
            .replace("xiaohongshu:b", "xiaohongshu:other");
        std::fs::write(&toml, changed).unwrap();
        fx.s.ops.tick(at(20, 5)).await;
        let pubs = fx.s.ops.mgr().record("bxs-1101").publications;
        assert_eq!(pubs[0].account_id, "xiaohongshu:b");
    }

    #[tokio::test]
    async fn an_account_added_after_confirming_is_left_out_of_the_post() {
        let fx = setup().await;
        ready_day(&fx, "2026-11-01", ItemStatus::Review);
        fx.s.ops
            .confirm_item(
                "bxs",
                "2026-11-01#1",
                "v001",
                xhs("运营标题".into(), "正文".into()),
            )
            .unwrap();
        // The topic gets a 抖音 account after the item was confirmed: it has no 抖音 copy.
        let mut plan = crate::serve::ops::load_plan(fx.s.ops.root(), "bxs").unwrap();
        plan.accounts = plan.accounts();
        plan.accounts.push(crate::serve::ops::TopicAccount {
            platform: "douyin".into(),
            account_id: "douyin:1".into(),
            nickname: "抖音号".into(),
        });
        crate::serve::ops::save_plan(fx.s.ops.root(), &plan).unwrap();
        fx.s.ops.tick(at(20, 5)).await;
        let it = fx.s.ops.state("bxs").items["2026-11-01#1"].clone();
        assert_eq!(it.posts.keys().collect::<Vec<_>>(), ["xiaohongshu"]);
        let pubs = fx.s.ops.mgr().record("bxs-1101").publications;
        assert!(pubs.iter().all(|p| p.account_id == "xiaohongshu:b"));
    }
}

/// Local `YYYY-MM-DDTHH:MM` of a date's slot (1-based); empty when it has none.
fn planned_time(slots: &super::Slots, date: &str, slot: u32) -> String {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .ok()
        .and_then(|d| {
            super::slots::slot_times(slots, d)
                .get(slot.saturating_sub(1) as usize)
                .copied()
        })
        .map(|t| t.format("%Y-%m-%dT%H:%M").to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod topic_tick_tests {
    use crate::serve::creation::shushu::fake::{fake, text};
    use crate::serve::ops::routes::tests::{serve_full, Srv};
    use crate::serve::ops::{Item, ItemStatus, PlatformCopy};
    use chrono::TimeZone;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    struct Fx {
        s: Srv,
        dir: tempfile::TempDir,
        sent: Arc<Mutex<Vec<String>>>,
        /// How 抖音 shows the posted video.
        douyin_vis: Arc<Mutex<String>>,
        /// Posts that turn up on 视频号 late.
        channels_late: Arc<Mutex<Vec<serde_json::Value>>>,
    }

    /// Posts go out (and turn up on the platform) unless the title says
    /// FAIL (a tool error) or UNCLEAR (bp dies mid-post).
    fn fake_bp(dir: &std::path::Path) -> String {
        let script = dir.join("bp.sh");
        std::fs::write(&script, format!(r#"#!/bin/sh
prompt=""
while [ $# -gt 0 ]; do case "$1" in -p) prompt="$2"; shift;; esac; shift; done
echo "$prompt" | head -1 >> "{d}/calls.txt"
say() {{ printf '%s\n' "$1"; }}
say '{{"type":"session_info","session_id":"S1"}}'
case "$prompt" in
*"[App 确认发布到"*)
  tool=shushu__xhs_publish_note
  case "$prompt" in *"确认发布到抖音"*) tool=shushu__douyin_publish;; *"确认发布到视频号"*) tool=shushu__channels_publish;; esac
  say "{{\"type\":\"tool_execution_start\",\"id\":\"t1\",\"name\":\"$tool\",\"args\":{{}}}}"
  case "$prompt" in
  *FAIL*) say "{{\"type\":\"tool_execution_end\",\"id\":\"t1\",\"name\":\"$tool\",\"output\":\"账号已失效\",\"is_error\":true}}"
     say '{{"type":"message_update","delta":{{"kind":"text","text":"@@failed 账号已失效\n"}}}}';;
  *UNCLEAR*) exit 1;;
  *) say "{{\"type\":\"tool_execution_end\",\"id\":\"t1\",\"name\":\"$tool\",\"output\":\"ok\",\"is_error\":false}}"
     say '{{"type":"message_update","delta":{{"kind":"text","text":"@@published\n"}}}}';;
  esac;;
*) say '{{"type":"message_update","delta":{{"kind":"text","text":"好"}}}}';;
esac
say '{{"type":"agent_end"}}'
"#, d = dir.display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script.display().to_string()
    }

    fn topic_json(auto: bool) -> serde_json::Value {
        json!({"name": "qz", "product": "全占说", "template": "p-x",
            "accounts": [
                {"platform": "douyin", "accountId": "douyin:1", "nickname": "全占说"},
                {"platform": "channels", "accountId": "channels:2", "nickname": "全占说"}],
            "perDay": 4, "autoPublish": auto,
            "slots": {"weekday": ["12:00", "17:30", "20:00", "21:45"],
                      "weekend": ["10:30", "15:00", "20:00", "22:00"]},
            "diskMinGb": 1})
    }

    /// A topic with a fake 薯薯 whose post lists hold every post that
    /// went out (by the title in the bp prompt); `shushu` false: no 薯薯.
    async fn setup(auto: bool, shushu: bool) -> Fx {
        setup_with(auto, shushu, false).await
    }

    /// `lists_fail`: 薯薯's post lists answer with an error.
    async fn setup_with(auto: bool, shushu: bool, lists_fail: bool) -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let douyin_vis = Arc::new(Mutex::new("public".to_string()));
        let vis = douyin_vis.clone();
        let channels_late: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
        let late = channels_late.clone();
        let url = if shushu {
            let now = chrono::Utc::now().to_rfc3339();
            let (url, _) = fake(move |name, args| match name {
                n if lists_fail && n.ends_with("_list_videos") || lists_fail && n.ends_with("_list_posts") => {
                    json!({"isError": true, "content": [{"type": "text", "text": "列表拉不到"}]})
                }
                // 运营 posts directly now: a tool error means nothing went out;
                // the fake lists decide what is visible.
                "check_session" => text(json!([{
                    "accountId": args["accountId"].as_str().unwrap_or(""),
                    "platform": "",
                    "nickname": "全占说",
                    "status": "ok",
                    "statusLabel": "有效"
                }])),
                "douyin_publish" | "channels_publish" => {
                    let desc = args["desc"].as_str().unwrap_or("");
                    let title = args["title"]
                        .as_str()
                        .or_else(|| args["shortTitle"].as_str())
                        .unwrap_or("");
                    if desc.contains("FAIL") || title.contains("FAIL") {
                        json!({"isError": true, "content": [{"type": "text", "text": "账号已失效"}]})
                    } else {
                        text(json!({"ok": true}))
                    }
                }
                // What a post without FAIL / UNCLEAR in its text looks like there.
                "douyin_list_videos" => text(json!({"posts": [{"id": "d1",
                    "title": "一口气讲清一件大事 抖音正文", "text": "一口气讲清一件大事 抖音正文",
                    "visibility": vis.lock().unwrap().clone(), "publishedAt": now, "url": "https://douyin/d1"}]})),
                "channels_list_posts" => {
                    let mut posts = vec![json!({"id": "c1", "title": "",
                        "text": "视频号正文", "visibility": "public", "publishedAt": now})];
                    posts.extend(late.lock().unwrap().iter().cloned());
                    text(json!({"posts": posts}))
                }
                _ => text(json!([])),
            })
            .await;
            Some(url)
        } else {
            // Configured, but nothing listens there.
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = l.local_addr().unwrap().port();
            drop(l);
            Some(format!("http://127.0.0.1:{port}/mcp/xiaohongshu"))
        };
        let sent: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let notifier: crate::serve::creation::runner::Notifier =
            Arc::new(move |_t: &str, body: &str, _p: &str| {
                log.lock().unwrap().push(body.to_string())
            });
        let s = serve_full(fake_bp(dir.path()), url, notifier).await;
        s.post("/api/ops/plans", topic_json(auto))
            .send()
            .await
            .unwrap();
        Fx {
            s,
            dir,
            sent,
            douyin_vis,
            channels_late,
        }
    }

    /// An item with a made video (v001) at `post_at`, in `status`.
    /// `mark` goes into the text: FAIL or UNCLEAR steer the fake bp.
    fn ready(fx: &Fx, slot: u32, post_at: &str, status: ItemStatus, mark: &str) -> String {
        let project = format!("qz-1111-{slot}");
        let v1 =
            fx.s.ops
                .root()
                .join(format!("projects/demo/{project}/builds/v001"));
        std::fs::create_dir_all(&v1).unwrap();
        std::fs::write(v1.join("manifest.json"), r#"{"created":"c","duration":30}"#).unwrap();
        std::fs::write(v1.join("out.mp4"), "mp4").unwrap();
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::planned("2026-11-11", slot, "t");
            d.post_at = post_at.into();
            d.project = Some(project);
            for (p, desc) in [("douyin", "抖音正文"), ("channels", "视频号正文")] {
                d.copy.insert(
                    p.into(),
                    PlatformCopy {
                        title: "一口气讲清一件大事".into(),
                        desc: format!("{desc} {mark}"),
                    },
                );
            }
            d.status = status;
            if status == ItemStatus::Confirmed {
                d.confirmed_version = Some("v001".into());
            }
            let id = d.id.clone();
            st.items.insert(id.clone(), d);
            id
        })
    }

    fn at(d: u32, h: u32, m: u32) -> chrono::DateTime<chrono::Local> {
        chrono::Local
            .with_ymd_and_hms(2026, 11, d, h, m, 0)
            .unwrap()
    }

    fn item(fx: &Fx, id: &str) -> Item {
        fx.s.ops.state("qz").items[id].clone()
    }

    fn pubs(fx: &Fx, slot: u32) -> Vec<crate::serve::creation::model::Publication> {
        fx.s.ops
            .mgr()
            .record(&format!("qz-1111-{slot}"))
            .publications
    }

    async fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..300 {
            if f() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("timed out waiting for {what}");
    }

    fn told(fx: &Fx, word: &str) -> usize {
        fx.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|b| b.contains(word))
            .count()
    }

    /// The day's hot item found at `found_at` (11-11 `HH:MM`), with a made
    /// video (v001) unless `status` is `Planned`.
    fn ready_hot(fx: &Fx, found_at: &str, status: ItemStatus) -> String {
        let project = "qz-1111-0".to_string();
        if status != ItemStatus::Planned {
            let v1 =
                fx.s.ops
                    .root()
                    .join(format!("projects/demo/{project}/builds/v001"));
            std::fs::create_dir_all(&v1).unwrap();
            std::fs::write(v1.join("manifest.json"), r#"{"created":"c","duration":30}"#).unwrap();
            std::fs::write(v1.join("out.mp4"), "mp4").unwrap();
        }
        fx.s.ops.with_state("qz", |st| {
            let info = crate::serve::ops::HotInfo {
                found_at: format!("2026-11-11T{found_at}"),
                sources: vec!["toutiao".into(), "baidu".into()],
                links: vec![],
                why: "反差".into(),
            };
            let mut d = Item::hot("2026-11-11", 1, "热点", info);
            if status != ItemStatus::Planned {
                d.project = Some(project);
            }
            for (p, desc) in [("douyin", "抖音正文"), ("channels", "视频号正文")] {
                d.copy.insert(
                    p.into(),
                    PlatformCopy {
                        title: "一口气讲清一件大事".into(),
                        desc: desc.into(),
                    },
                );
            }
            d.status = status;
            if status == ItemStatus::Confirmed {
                d.confirmed_version = Some("v001".into());
            }
            let id = d.id.clone();
            st.items.insert(id.clone(), d);
            id
        })
    }

    fn plan(fx: &Fx) -> crate::serve::ops::PlanConfig {
        crate::serve::ops::load_plan(fx.s.ops.root(), "qz").unwrap()
    }

    #[tokio::test]
    async fn a_confirmed_hot_item_posts_at_once_however_late() {
        let fx = setup(false, true).await;
        let id = ready_hot(&fx, "03:10", ItemStatus::Confirmed);
        fx.s.ops.tick(at(11, 3, 50)).await;
        let it = item(&fx, &id);
        assert_ne!(it.status, ItemStatus::Confirmed, "it went out");
        assert_eq!(it.post_at, "2026-11-11T03:50");
        assert_eq!(it.posts["douyin"].due, "2026-11-11T03:50");
        assert_eq!(told(&fx, "顺延"), 0);
    }

    #[tokio::test]
    async fn a_hot_item_and_a_regular_one_do_not_move_each_other() {
        let fx = setup(false, true).await;
        let regular = ready(&fx, 3, "2026-11-11T20:00", ItemStatus::Confirmed, "");
        let hot = ready_hot(&fx, "19:10", ItemStatus::Confirmed);
        fx.s.ops.tick(at(11, 19, 55)).await;
        until("hot douyin out", || {
            item(&fx, &hot).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        assert_eq!(item(&fx, &hot).post_at, "2026-11-11T19:55");
        fx.s.ops.tick(at(11, 20, 0)).await;
        let r = item(&fx, &regular);
        assert_ne!(
            r.status,
            ItemStatus::Confirmed,
            "the regular one went out too"
        );
        assert_eq!(r.post_at, "2026-11-11T20:00");
        assert_eq!(told(&fx, "顺延"), 0);
        fx.s.ops.tick(at(11, 20, 30)).await;
        until("hot all out", || {
            item(&fx, &hot).status == ItemStatus::Posted
        })
        .await;
        fx.s.ops.tick(at(11, 20, 35)).await;
        assert_eq!(told(&fx, "热点已发"), 1);
    }

    #[tokio::test]
    async fn an_unmade_hot_item_is_never_rescheduled() {
        let fx = setup(false, true).await;
        let id = ready_hot(&fx, "10:00", ItemStatus::Planned);
        fx.s.ops
            .move_items(&plan(&fx), at(11, 10, 40).naive_local());
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Planned);
        assert_eq!(it.post_at, "2026-11-11T10:00");
        assert_eq!(told(&fx, "顺延"), 0);
    }

    #[tokio::test]
    async fn a_hot_item_past_its_deadline_never_posts() {
        let fx = setup(true, true).await;
        let id = ready_hot(&fx, "10:00", ItemStatus::Review);
        fx.s.ops.tick(at(11, 12, 31)).await;
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Failed);
        assert!(
            it.error.as_deref().unwrap_or("").contains("两个半小时"),
            "{:?}",
            it.error
        );
        assert_eq!(told(&fx, "两个半小时"), 1);
        fx.s.ops.tick(at(11, 12, 40)).await;
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Failed);
        assert!(it.posts.values().all(|p| p.status == ItemStatus::Planned));
        assert!(pubs(&fx, 0).is_empty(), "nothing went out");
    }

    #[tokio::test]
    async fn an_expired_hot_item_back_in_review_is_not_confirmed() {
        let fx = setup(true, true).await;
        let id = ready_hot(&fx, "10:00", ItemStatus::Review);
        // A worker wrote Review after this tick's expiry check.
        fx.s.ops
            .move_items(&plan(&fx), at(11, 12, 31).naive_local());
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Review);
        assert!(it.posts.is_empty());
    }

    #[tokio::test]
    async fn a_hot_item_inside_its_deadline_still_posts() {
        let fx = setup(true, true).await;
        let id = ready_hot(&fx, "10:00", ItemStatus::Review);
        fx.s.ops.tick(at(11, 12, 29)).await;
        assert_ne!(item(&fx, &id).status, ItemStatus::Failed);
        assert_ne!(item(&fx, &id).status, ItemStatus::Review);
    }

    #[tokio::test]
    async fn a_hot_item_does_not_push_new_regular_items_away() {
        let fx = setup(false, true).await;
        fx.s.ops.with_state("qz", |st| {
            let info = crate::serve::ops::HotInfo {
                found_at: "2026-11-12T12:05".into(),
                ..Default::default()
            };
            let mut d = Item::hot("2026-11-12", 1, "热点", info);
            d.status = ItemStatus::Posted;
            st.items.insert(d.id.clone(), d);
        });
        std::fs::write(
            fx.s.ops.root().join("operations/qz/schedule.json"),
            r#"[{"date": "2026-11-12", "slot": 1, "topic": "常规", "title": "常规标题"}]"#,
        )
        .unwrap();
        fx.s.ops.sync_schedule("qz", "2026-11-11").unwrap();
        assert_eq!(item(&fx, "2026-11-12#1").post_at, "2026-11-12T12:00");
    }

    #[tokio::test]
    async fn a_tick_while_one_runs_is_skipped() {
        let fx = setup(false, true).await;
        let held = fx.s.ops.inner.ticking.try_lock().unwrap();
        assert!(!fx.s.ops.tick_if_free(at(11, 12, 0)).await);
        drop(held);
        assert!(fx.s.ops.tick_if_free(at(11, 12, 0)).await);
    }

    #[tokio::test]
    async fn each_limit_is_told_once() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("douyin out", || {
            item(&fx, &id).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        *fx.douyin_vis.lock().unwrap() = "private".into();
        fx.s.ops.tick(at(11, 18, 1)).await;
        fx.s.ops.tick(at(11, 18, 6)).await;
        fx.s.ops.tick(at(12, 0, 1)).await;
        assert_eq!(told(&fx, "疑似限流"), 1);
        assert!(fx
            .sent
            .lock()
            .unwrap()
            .iter()
            .any(|b| b.contains("抖音") && b.contains("仅自己可见")));
        let metrics =
            fx.s.ops
                .root()
                .join("operations/qz/metrics/2026-11-11-douyin.json");
        assert!(std::fs::read_to_string(metrics).unwrap().contains("d1"));
    }

    #[tokio::test]
    async fn metrics_failure_does_not_stop_posting() {
        let fx = setup_with(false, true, true).await;
        ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.tick(at(11, 12, 1)).await;
        assert_eq!(pubs(&fx, 1).len(), 1, "posted though the numbers failed");
    }

    #[tokio::test]
    async fn duty_runs_once_after_plan_at() {
        let fx = setup(false, true).await;
        let duties = || {
            std::fs::read_to_string(fx.dir.path().join("calls.txt"))
                .unwrap_or_default()
                .matches("[运营选题 qz]")
                .count()
        };
        fx.s.ops.tick(at(11, 17, 59)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(duties(), 0, "not before plan_at");
        fx.s.ops.tick(at(11, 18, 0)).await;
        until("duty", || duties() == 1 && !fx.s.ops.agent_busy("qz")).await;
        fx.s.ops.tick(at(11, 18, 30)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(duties(), 1, "once a day");
    }

    #[tokio::test]
    async fn douyin_titles_up_to_30_go_out() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.with_state("qz", |st| {
            st.items
                .get_mut(&id)
                .unwrap()
                .copy
                .get_mut("douyin")
                .unwrap()
                .title = "一口气讲清一件大事一口气讲清一件大事一口气讲清一件".into()
        });
        fx.s.ops.tick(at(11, 12, 1)).await;
        assert_eq!(
            pubs(&fx, 1).len(),
            1,
            "{:?}",
            item(&fx, &id).posts["douyin"]
        );
    }

    #[tokio::test]
    async fn two_due_items_never_go_out_together() {
        let fx = setup(false, true).await;
        let a = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        let b = ready(&fx, 2, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.tick(at(11, 12, 1)).await;
        let (ia, ib) = (item(&fx, &a), item(&fx, &b));
        assert_eq!(ia.status, ItemStatus::Posting);
        assert_eq!(ib.status, ItemStatus::Confirmed);
        assert_eq!(ib.post_at, "2026-11-11T17:30");
    }

    #[tokio::test]
    async fn retry_finds_a_late_post_instead_of_posting_again() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.with_state("qz", |st| {
            st.items
                .get_mut(&id)
                .unwrap()
                .copy
                .get_mut("channels")
                .unwrap()
                .desc = "视频号正文 FAIL".into()
        });
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("douyin out", || {
            item(&fx, &id).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        fx.s.ops.tick(at(11, 12, 11)).await;
        until("failed", || item(&fx, &id).status == ItemStatus::Failed).await;
        // It did go out after all, just late.
        fx.channels_late.lock().unwrap().push(json!({"id": "c9", "title": "",
            "text": "视频号正文 FAIL", "visibility": "public", "publishedAt": chrono::Utc::now().to_rfc3339()}));
        let it =
            fx.s.ops
                .retry_item_platform("qz", &id, "channels")
                .await
                .unwrap();
        assert_eq!(it.posts["channels"].status, ItemStatus::Posted);
        assert_eq!(it.status, ItemStatus::Posted);
        let channels = pubs(&fx, 1)
            .into_iter()
            .filter(|p| p.platform == "channels")
            .count();
        assert_eq!(channels, 1, "not posted a second time");
    }

    #[tokio::test]
    async fn shushu_not_running_fails_with_a_reason() {
        let fx = setup(false, false).await;
        // 薯薯 is configured but nothing answers there.
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        // Tried again twice, 10 minutes apart, then it fails with the reason.
        for m in [1, 11, 21] {
            fx.s.ops.tick(at(11, 12, m)).await;
        }
        let it = item(&fx, &id);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Failed);
        assert!(
            it.posts["douyin"]
                .error
                .as_deref()
                .unwrap_or("")
                .contains("连不上发布 MCP"),
            "{:?}",
            it.posts["douyin"]
        );
        assert!(pubs(&fx, 1).is_empty());
    }

    #[tokio::test]
    async fn a_post_stuck_without_a_publication_turns_unclear() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T10:00", ItemStatus::Confirmed, "");
        fx.s.ops.with_state("qz", |st| {
            let d = st.items.get_mut(&id).unwrap();
            d.status = ItemStatus::Posting;
            d.posts.insert(
                "douyin".into(),
                crate::serve::ops::PlatformPost {
                    due: "2026-11-11T10:00".into(),
                    status: ItemStatus::Posting,
                    account_id: "douyin:1".into(),
                    nickname: "全占说".into(),
                    publication: None,
                    url: None,
                    error: None,
                    retries: 0,
                },
            );
        });
        fx.s.ops.tick(at(11, 12, 1)).await;
        let it = item(&fx, &id);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Unclear);
        assert_eq!(it.status, ItemStatus::Unclear);
    }

    #[tokio::test]
    async fn copy_that_cannot_go_out_is_told_once_not_every_tick() {
        let fx = setup(true, true).await;
        // A slot of its own: other tests' builds of qz-1111-1 hold its recovery back.
        let id = ready(&fx, 9, "2026-11-11T20:00", ItemStatus::Review, "");
        // Long enough that a failed item with this video would be taken back to review.
        std::fs::write(
            fx.s.ops
                .root()
                .join("projects/demo/qz-1111-9/builds/v001/manifest.json"),
            r#"{"created":"c","duration":1200}"#,
        )
        .unwrap();
        fx.s.ops.with_state("qz", |st| {
            let d = st.items.get_mut(&id).unwrap();
            d.copy.get_mut("channels").unwrap().title = "你上几年级".into();
        });
        for m in 0..3 {
            fx.s.ops.tick(at(11, 12, m)).await;
        }
        assert_eq!(told(&fx, "没能自动发"), 1);
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Failed);
        assert!(it.error.unwrap_or_default().contains("6–16"));
        // Fixed copy goes out on its own again.
        let mut copy = it.copy.clone();
        copy.get_mut("channels").unwrap().title = "问同学上几年级".into();
        fx.s.ops.set_copy("qz", &id, copy).unwrap();
        fx.s.ops.tick(at(11, 12, 5)).await;
        assert_eq!(item(&fx, &id).status, ItemStatus::Confirmed);
    }

    #[tokio::test]
    async fn a_stale_switch_does_not_auto_confirm() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Review, "");
        // The tick read the plan while the switch was on; it is off now.
        let mut stale = crate::serve::ops::load_plan(fx.s.ops.root(), "qz").unwrap();
        stale.auto_publish = true;
        fx.s.ops.tick_plan(&stale, at(11, 11, 0)).await;
        assert_eq!(item(&fx, &id).status, ItemStatus::Review);
    }

    #[tokio::test]
    async fn a_failed_video_is_told_and_can_be_redone() {
        let fx = setup(false, true).await;
        fx.s.ops.with_state("qz", |st| {
            let mut d = Item::planned("2026-11-12", 1, "t");
            d.post_at = "2026-11-12T12:00".into();
            st.items.insert(d.id.clone(), d);
        });
        fx.s.ops.start_generating();
        until("made", || !fx.s.ops.generating()).await;
        assert_eq!(item(&fx, "2026-11-12#1").status, ItemStatus::Failed);
        assert_eq!(told(&fx, "没做出来"), 1);
        fx.s.ops.redo_item("qz", "2026-11-12#1", "").unwrap();
        assert_eq!(item(&fx, "2026-11-12#1").status, ItemStatus::Planned);
    }

    #[tokio::test]
    async fn a_made_video_can_be_redone_but_not_one_that_went_out() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-12T12:00", ItemStatus::Review, "");
        fx.s.ops.redo_item("qz", &id, "").unwrap();
        assert!(matches!(
            item(&fx, &id).status,
            ItemStatus::Planned | ItemStatus::Generating
        ));
        let posted = ready(&fx, 2, "2026-11-12T17:30", ItemStatus::Posted, "");
        assert!(fx.s.ops.redo_item("qz", &posted, "").is_err());
    }

    #[tokio::test]
    async fn a_video_no_platform_took_can_be_redone_and_goes_out_again() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-12T12:00", ItemStatus::Failed, "");
        fx.s.ops.with_state("qz", |st| {
            let d = st.items.get_mut(&id).unwrap();
            d.posts.insert(
                "channels".into(),
                crate::serve::ops::PlatformPost {
                    due: "2026-11-12T12:10".into(),
                    status: ItemStatus::Failed,
                    account_id: "channels:1".into(),
                    nickname: "全占说".into(),
                    publication: None,
                    url: None,
                    error: Some("视频号要竖版（3:4）的视频".into()),
                    retries: 0,
                },
            );
        });
        fx.s.ops.redo_item("qz", &id, "改成竖版").unwrap();
        let it = item(&fx, &id);
        assert!(matches!(
            it.status,
            ItemStatus::Planned | ItemStatus::Generating
        ));
        let post = &it.posts["channels"];
        assert_eq!(post.status, ItemStatus::Planned);
        assert_eq!(post.error, None);
        assert_eq!(post.due, "");
    }

    #[tokio::test]
    async fn auto_off_never_posts_unconfirmed() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Review, "");
        fx.s.ops.tick(at(11, 12, 2)).await;
        assert!(pubs(&fx, 1).is_empty());
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Review);
        assert_eq!(it.post_at, "2026-11-11T17:30");
        assert_eq!(told(&fx, "顺延"), 1);
    }

    #[tokio::test]
    async fn auto_on_posts_at_its_time_on_both_platforms() {
        let fx = setup(true, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Review, "");
        fx.s.ops.tick(at(11, 11, 55)).await;
        assert!(pubs(&fx, 1).is_empty(), "not before its time");
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("douyin out", || {
            item(&fx, &id).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        assert_eq!(pubs(&fx, 1)[0].platform, "douyin");
        assert_eq!(item(&fx, &id).posts["channels"].due, "2026-11-11T12:10");
        fx.s.ops.tick(at(11, 12, 5)).await;
        assert_eq!(pubs(&fx, 1).len(), 1, "channels waits its ten minutes");
        fx.s.ops.tick(at(11, 12, 11)).await;
        until("both posted", || {
            item(&fx, &id).status == ItemStatus::Posted
        })
        .await;
        let it = item(&fx, &id);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Posted);
        assert_eq!(it.posts["channels"].status, ItemStatus::Posted);
        assert_eq!(pubs(&fx, 1).len(), 2);
    }

    #[tokio::test]
    async fn confirmed_late_goes_to_next_free_slot() {
        let fx = setup(false, true).await;
        let ids: Vec<String> = [(1, "12:00"), (2, "17:30"), (3, "20:00")]
            .iter()
            .map(|(n, t)| ready(&fx, *n, &format!("2026-11-11T{t}"), ItemStatus::Review, ""))
            .collect();
        let copy = std::collections::BTreeMap::new();
        for id in &ids {
            fx.s.ops
                .confirm_and_schedule("qz", id, "v001", copy.clone(), at(11, 21, 0))
                .unwrap();
        }
        let times: Vec<String> = ids.iter().map(|id| item(&fx, id).post_at).collect();
        assert_eq!(
            times,
            ["2026-11-11T21:45", "2026-11-12T12:00", "2026-11-12T17:30"]
        );
        assert!(pubs(&fx, 1).is_empty(), "nothing goes out at once");
    }

    #[tokio::test]
    async fn woken_late_spreads_confirmed_items_out() {
        let fx = setup(false, true).await;
        let a = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        let b = ready(&fx, 2, "2026-11-11T17:30", ItemStatus::Confirmed, "");
        // The Mac slept through both.
        fx.s.ops.tick(at(11, 19, 0)).await;
        assert!(pubs(&fx, 1).is_empty() && pubs(&fx, 2).is_empty());
        assert_eq!(item(&fx, &a).post_at, "2026-11-11T20:00");
        assert_eq!(item(&fx, &b).post_at, "2026-11-12T12:00");
    }

    #[tokio::test]
    async fn one_platform_fails_the_other_stays_posted() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        // 视频号's copy carries the word that makes its post fail.
        fx.s.ops.with_state("qz", |st| {
            st.items
                .get_mut(&id)
                .unwrap()
                .copy
                .get_mut("channels")
                .unwrap()
                .desc = "视频号正文 FAIL".into()
        });
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("douyin out", || {
            item(&fx, &id).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        fx.s.ops.tick(at(11, 12, 11)).await;
        until("settled", || item(&fx, &id).status == ItemStatus::Failed).await;
        let it = item(&fx, &id);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Posted);
        assert_eq!(it.posts["channels"].status, ItemStatus::Failed);
        fx.s.ops.with_state("qz", |st| {
            st.items
                .get_mut(&id)
                .unwrap()
                .copy
                .get_mut("channels")
                .unwrap()
                .desc = "视频号正文".into()
        });
        fx.s.ops
            .retry_item_platform("qz", &id, "channels")
            .await
            .unwrap();
        assert!(fx
            .s
            .ops
            .retry_item_platform("qz", &id, "douyin")
            .await
            .is_err());
        // retry_item_platform sets the new due in real time; tick with the
        // clock the test process actually has.
        fx.s.ops.tick(chrono::Local::now()).await;
        until("posted", || item(&fx, &id).status == ItemStatus::Posted).await;
        let platforms: Vec<String> = pubs(&fx, 1).into_iter().map(|p| p.platform).collect();
        assert_eq!(platforms.iter().filter(|p| *p == "douyin").count(), 1);
        assert_eq!(platforms.iter().filter(|p| *p == "channels").count(), 2);
    }

    #[tokio::test]
    async fn switch_off_while_posting_leaves_it() {
        let fx = setup(true, true).await;
        let a = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Review, "");
        let b = ready(&fx, 2, "2026-11-11T17:30", ItemStatus::Review, "");
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("douyin out", || {
            item(&fx, &a).posts["douyin"].status == ItemStatus::Posted
        })
        .await;
        fx.s.ops.set_auto_publish("qz", false).unwrap();
        let text =
            std::fs::read_to_string(fx.s.ops.root().join("operations/qz/plan.toml")).unwrap();
        assert!(text.contains("autoPublish = false"), "{text}");
        fx.s.ops.tick(at(11, 12, 11)).await;
        until("channels out", || pubs(&fx, 1).len() == 2).await;
        fx.s.ops.tick(at(11, 17, 31)).await;
        assert!(pubs(&fx, 2).is_empty());
        assert_eq!(item(&fx, &b).status, ItemStatus::Review);
    }

    #[tokio::test]
    async fn restart_while_posting_checks_instead_of_reposting() {
        let fx = setup(false, true).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "UNCLEAR");
        fx.s.ops.tick(at(11, 12, 1)).await;
        until("unclear", || {
            item(&fx, &id).posts["douyin"].status == ItemStatus::Unclear
        })
        .await;
        fx.s.ops.tick(at(11, 12, 30)).await;
        until("channels unclear too", || {
            item(&fx, &id).status == ItemStatus::Unclear
        })
        .await;
        fx.s.ops.tick(at(11, 13, 0)).await;
        let douyin = pubs(&fx, 1)
            .into_iter()
            .filter(|p| p.platform == "douyin")
            .count();
        assert_eq!(douyin, 1, "never posted again");
        assert_eq!(item(&fx, &id).status, ItemStatus::Unclear);
    }

    fn post_on(fx: &Fx, id: &str, platform: &str, due: &str, status: ItemStatus) {
        fx.s.ops.with_state("qz", |st| {
            let d = st.items.get_mut(id).unwrap();
            d.posts.insert(
                platform.into(),
                crate::serve::ops::PlatformPost {
                    due: due.into(),
                    status,
                    account_id: String::new(),
                    nickname: String::new(),
                    publication: None,
                    url: None,
                    error: None,
                    retries: 0,
                },
            );
        });
    }

    #[tokio::test]
    async fn confirming_a_half_posted_item_is_refused() {
        let fx = setup(false, false).await;
        // 视频号 went out, 抖音 failed: the way on is 重发, not a new confirmation.
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Failed, "");
        post_on(&fx, &id, "channels", "2026-11-11T12:10", ItemStatus::Posted);
        post_on(&fx, &id, "douyin", "2026-11-11T12:00", ItemStatus::Failed);
        let r = fx.s.ops.confirm_and_schedule(
            "qz",
            &id,
            "v001",
            std::collections::BTreeMap::new(),
            at(11, 12, 30),
        );
        assert!(r.is_err());
        assert_eq!(
            item(&fx, &id).post_at,
            "2026-11-11T12:00",
            "not moved to a later slot"
        );
        let _ = &fx.dir;
    }

    #[tokio::test]
    async fn a_posted_item_shows_when_it_went_out() {
        let fx = setup(false, false).await;
        let id = ready(&fx, 1, "2026-11-12T17:30", ItemStatus::Posted, "");
        post_on(&fx, &id, "channels", "2026-11-11T12:10", ItemStatus::Posted);
        post_on(&fx, &id, "douyin", "2026-11-11T12:50", ItemStatus::Posted);
        fx.s.ops.tick(at(11, 13, 0)).await;
        assert_eq!(item(&fx, &id).post_at, "2026-11-11T12:10");
        let _ = &fx.dir;
    }

    #[tokio::test]
    async fn shushu_down_retries_twice_then_fails() {
        let fx = setup(false, false).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        fx.s.ops.tick(at(11, 12, 1)).await;
        // Nothing was uploaded: try again in 10 minutes instead of giving up.
        let it = item(&fx, &id);
        assert_ne!(it.status, ItemStatus::Failed);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Planned);
        assert_eq!(it.posts["douyin"].retries, 1);
        assert_eq!(it.posts["douyin"].due, "2026-11-11T12:11");
        assert!(it.posts["douyin"]
            .error
            .as_deref()
            .unwrap_or("")
            .contains("连不上发布 MCP"));
        fx.s.ops.tick(at(11, 12, 11)).await;
        assert_eq!(item(&fx, &id).posts["douyin"].retries, 2);
        fx.s.ops.tick(at(11, 12, 21)).await;
        assert_eq!(item(&fx, &id).posts["douyin"].status, ItemStatus::Failed);
        // 视频号 goes out a little after 抖音, so its last try is later.
        fx.s.ops.tick(at(11, 12, 31)).await;
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Failed);
        assert_eq!(it.posts["channels"].status, ItemStatus::Failed);
        assert!(it.posts["douyin"]
            .error
            .as_deref()
            .unwrap_or("")
            .contains("连不上发布 MCP"));
        let _ = &fx.dir;
    }

    #[tokio::test]
    async fn shushu_down_fails_once() {
        let fx = setup(false, false).await;
        let id = ready(&fx, 1, "2026-11-11T12:00", ItemStatus::Confirmed, "");
        // Each platform is tried 3 times, 10 minutes apart, before it fails.
        for m in [1, 11, 21, 31, 41] {
            fx.s.ops.tick(at(11, 12, m)).await;
        }
        let it = item(&fx, &id);
        assert_eq!(it.status, ItemStatus::Failed);
        assert_eq!(it.posts["douyin"].status, ItemStatus::Failed);
        assert_eq!(told(&fx, "没发成"), 1, "told once, not every tick");
        let _ = &fx.dir;
    }
}

/// A platform's name for the user.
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

/// Whether some process is still working on the project (a build the run
/// left running): one whose command line names it.
/// A failed build's last lines that say why: bun's own banner and
/// "script exited" line say nothing, and stack frames only add length.
fn build_error(out: &str) -> String {
    let said: Vec<&str> = out
        .lines()
        .map(str::trim)
        .filter(|l| {
            !l.is_empty()
                && !l.starts_with("Bun v")
                && !l.starts_with("at ")
                && !l.starts_with("$ ")
                && !(l.starts_with("error: script") && l.contains("exited with code"))
        })
        .collect();
    said[said.len().saturating_sub(3)..].join(" / ")
}

fn building(project: &str) -> bool {
    std::process::Command::new("pgrep")
        .args([
            "-f",
            &format!("projects/demo/{project}( |/|$)|build {project}( |$)"),
        ])
        .output()
        .is_ok_and(|o| o.status.success())
}
