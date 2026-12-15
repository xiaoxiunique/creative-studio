import { describe, expect, test } from "bun:test";
import { toDetail, type CreationSegment } from "../src/renderer/src/creation/types";
import { changePosition, changedSegments } from "../src/renderer/src/creation/changes";
import { toDetail as toBoard, toOpsItem, toTopic } from "../src/renderer/src/ops/types";
import { filterProjects, previewVersion, reviewIndex, sameWork } from "../src/renderer/src/ops/review";
import { OTHER_TAB } from "../src/renderer/src/creation/rules";
import { copyPlatforms, postingAccounts } from "../src/renderer/src/ops/settings";
import { needsYou, postedItems, withHistory } from "../src/renderer/src/ops/board";

const item = (id: string, status: string, values: object = {}) =>
  toOpsItem({ id, status, title: "同名作品", postAt: "2026-12-16T17:30", ...values });
const video = item("16#1", "review", { project: "port", confirmedVersion: "v001", latestVersion: "v002" });
const published = item("16#3", "posted", { project: "previous", posts: { channels: { status: "posted" } } });
const plans = [
  { plan: toTopic({ name: "history" }), items: [
    video, item("16#2", "failed", { topic: "需要重做" }), published, item("16#4", "generating"),
    item("16#5", "review", { project: "wind", postAt: "2026-12-15T18:20" }),
  ] },
  { plan: toTopic({ name: "auto", autoPublish: true }), items: [
    item("16#1", "unclear", { project: "ship", posts: { douyin: { status: "unclear" }, channels: { status: "posted" } } }),
    item("16#2", "review", { project: "auto" }),
  ] },
];

describe("从创作处理运营计划", () => {
  test("跨计划条目按动作和排期排序，同一天同槽位不会串，既有已发记录及自动计划保留", () => {
    const before = JSON.stringify(plans);
    const { pending, byProject } = reviewIndex(plans);
    expect(pending.map(w => w.action)).toEqual(["confirm", "confirm", "retry", "redo"]);
    expect(pending.map(w => w.item.project)).toEqual(["wind", "port", "ship", null]);
    expect(new Set(pending.map(w => w.key)).size).toBe(4);
    expect(pending.length).toBe(plans.reduce((n, p) => n + needsYou(p.items, p.plan.autoPublish), 0));
    expect(byProject.get("auto")?.plan.autoPublish).toBe(true);
    expect(byProject.get("previous")?.item).toBe(published);
    expect(postedItems(plans[0].items)).toEqual([published]);
    expect(JSON.stringify(plans)).toBe(before);
  });
  test("用列表补回历史，仅取同一计划已结束的条目，保留详情中的状态、指标和聊天", () => {
    const detail = toBoard({ plan: { name: "history" }, items: [video],
      stats: { channels: { viewsTotal: 321, followers: 42 } }, messages: [{ role: "user", text: "接着讲" }] });
    const older = item("old", "posted", { postAt: "", date: "2026-01-01" });
    const skipped = item("skip", "skipped");
    const completed = withHistory(detail, [
      { plan: plans[1].plan, items: [item("other", "posted")] },
      { plan: plans[0].plan, items: [...plans[0].items, older, skipped, { ...video, status: "posted" }] },
    ]);
    expect(completed.items).toEqual([video, published, older, skipped]);
    expect(postedItems(completed.items)).toEqual([published, older]);
    expect(completed.stats.channels.followers).toBe(42);
    expect(completed.messages[0].text).toBe("接着讲");
    expect(detail.items).toEqual([video]);
  });
  test("兼容旧计划的单账号和平台，原始配置保持不变", () => {
    const old = toTopic({ accountId: "old", nickname: "旧号" });
    expect(copyPlatforms(video, old)).toEqual(["xiaohongshu"]);
    expect(postingAccounts({ ...old, accountId: "channels:x" })[0].platform).toBe("channels");
    expect(postingAccounts({ ...old, accountId: "legacy:x" })[0].platform).toBe("xiaohongshu");
    expect(old.accounts).toEqual([]);
  });
  test("提交前用当前排期复核，换账号、更改文案、更新版本和其他端确认都会阻止旧操作", () => {
    const work = reviewIndex(plans).byProject.get("port")!;
    expect(sameWork(work, JSON.parse(JSON.stringify(work)))).toBe(true);
    expect(sameWork(work, undefined)).toBe(false);
    for (const delta of [{ status: "confirmed" as const }, { latestVersion: "v003" }, { postAt: "2026-12-16T21:00" },
      { copy: { channels: { title: "别处修改", desc: "" } } }]) {
      expect(sameWork(work, { ...work, item: { ...work.item, ...delta } })).toBe(false);
    }
    expect(sameWork(work, { ...work, plan: { ...work.plan, accountId: "channels:new" } })).toBe(false);
    expect(sameWork(work, { ...work, plan: { ...work.plan, autoPublish: true } })).toBe(false);
  });
  test("以前确认过的项目重做失败，仅有预留的计划时也能在制作失败里找到", () => {
    const remake = item("old#1", "failed", { posts: { channels: { status: "planned" } } });
    const { pending } = reviewIndex([{ plan: plans[1].plan, items: [remake] }]);
    expect(pending[0]?.action).toBe("redo");
  });
  test("重新待确认显示最新成片，已发或重试仍指向当初确认的版本", () => {
    expect(previewVersion(video)).toBe("v002");
    expect(previewVersion({ ...video, status: "unclear" })).toBe("v001");
    expect(previewVersion({ ...video, latestVersion: null })).toBeNull();
  });
  test("只按项目名关联，手动项目和自动计划不占待办，无项目的失败也能找到", () => {
    const { pending } = reviewIndex(plans);
    const projects = [
      toDetail({ name: "port", tags: ["海上丝路", "历史"] }),
      toDetail({ name: "manual", tags: ["海上丝路"], title: "同名作品", run: { id: "r", status: "working" } }),
      toDetail({ name: "replied", run: { id: "r2", status: "replied" } }),
    ];
    const result = filterProjects(projects, pending, "pending", "海上丝路", "#历史");
    expect(result.counts).toEqual({ all: 3, pending: 4, working: 1 });
    expect(result.queue.map(w => w.item)).toEqual([video]);
    expect(result.tabs.find(t => t.id === "海上丝路")?.count).toBe(1);
    expect(filterProjects(projects, pending, "working", "", "").shown.map(p => p.name)).toEqual(["manual"]);
    expect(filterProjects(projects, pending, "pending", OTHER_TAB, "重做").queue[0]?.action).toBe("redo");
  });
});

test("只看改动跳过空隙，保留原时间和新增段，越界、非法和未改动段不误播", () => {
  const segment = (t0: number, dur: number, change = "changed"): CreationSegment => ({ id: String(t0), t0, dur, change });
  const changes = changedSegments([segment(6.5, 1.5, "new"), segment(2, 2), segment(4, 1, "same"), segment(0, 0),
    segment(-2, 1), segment(10, Infinity), segment(12, 1, "unknown"), segment(20, 1)]);
  expect(changes.map(s => s.t0)).toEqual([2, 6.5, 20]);
  expect([0, 2.7, 4, 7, 8].map(t => changePosition(changes, t, 15))).toEqual([2, 2.7, 6.5, 7, null]);
  expect(changePosition([], 0, 10)).toBeNull();
});
