import { describe, expect, test } from "bun:test";
import { canRedo, canSwap, itemsOn, needsYou, nextAction, nextDays, postedItems, retryable, statusLabel, stepIndex, versionLine, weekDays } from "../src/renderer/src/ops/board";
import { toDetail, toOpsItem, type OpsItem } from "../src/renderer/src/ops/types";

const item = (patch: Record<string, unknown>): OpsItem =>
  toOpsItem({
    id: "2026-11-11#2", date: "2026-11-11", slot: 2, postAt: "2026-11-11T17:30", status: "planned",
    topic: "t", copy: { douyin: { title: "切尔诺贝利那一夜", desc: "正文" } }, posts: {}, ...patch,
  });

describe("运营看板的一条", () => {
  test("进度：定题 → 写稿 → 做视频 → 待发 → 已发", () => {
    expect(stepIndex(item({ copy: {} }))).toBe(0);
    expect(stepIndex(item({}))).toBe(1);
    expect(stepIndex(item({ status: "generating" }))).toBe(2);
    expect(stepIndex(item({ status: "review" }))).toBe(3);
    expect(stepIndex(item({ status: "posting" }))).toBe(3);
    expect(stepIndex(item({ status: "posted" }))).toBe(4);
    // 视频没做出来：停在「做视频」，不是「待发」
    expect(stepIndex(item({ status: "failed", posts: {} }))).toBe(2);
  });

  test("状态文字跟着自动发布开关", () => {
    expect(statusLabel(item({ status: "review" }), false)).toBe("等你确认");
    expect(statusLabel(item({ status: "review" }), true)).toBe("将自动发布");
    expect(statusLabel(item({ status: "confirmed" }), false)).toBe("已确认");
    expect(statusLabel(item({ status: "planned", redoFrom: "v001" }), false)).toBe("重做排队中");
    expect(statusLabel(item({ status: "generating" }), false)).toBe("做视频中");
    // 视频没做出来（什么都没排到平台上）不是「没发成」
    expect(statusLabel(item({ status: "failed" }), false)).toBe("没做出来");
    expect(statusLabel(item({ status: "failed", posts: { douyin: { status: "failed" } } }), false)).toBe("没发成");
    expect(statusLabel(item({ status: "unclear" }), false)).toBe("结果不明");
  });

  test("要你做的事：确认，或者重发失败的平台", () => {
    expect(nextAction(item({ status: "review" }), false)).toBe("confirm");
    expect(nextAction(item({ status: "review" }), true)).toBe("none");
    expect(
      nextAction(item({ status: "failed", posts: { douyin: { status: "posted" }, channels: { status: "failed", error: "账号已失效" } } }), false),
    ).toBe("retry");
    expect(nextAction(item({ status: "posted" }), false)).toBe("none");
    // 不确定发没发出去：amux 先去平台上找，没有才重发
    const unclear = item({ status: "unclear", posts: { douyin: { status: "unclear" }, channels: { status: "posted" } } });
    expect(nextAction(unclear, false)).toBe("retry");
    expect(retryable(unclear)).toEqual(["douyin"]);
    // 视频没做出来（什么都没发）：重做
    expect(nextAction(item({ status: "failed", posts: {} }), false)).toBe("redo");
  });

  test("只有明天以后、还没开始做的能换题", () => {
    expect(canSwap(item({ date: "2026-11-12" }), "2026-11-11")).toBe(true);
    expect(canSwap(item({ date: "2026-11-11" }), "2026-11-11")).toBe(false);
    expect(canSwap(item({ date: "2026-11-12", status: "review" }), "2026-11-11")).toBe(false);
    expect(canSwap(item({ date: "2026-11-12", project: "qz-1112-1" }), "2026-11-11")).toBe(false);
  });

  test("按发布那天归到看板上（顺延到明天的算明天）", () => {
    const items = [item({}), item({ id: "2026-11-11#3", postAt: "2026-11-12T12:00" })];
    expect(itemsOn(items, "2026-11-11").map((i) => i.id)).toEqual(["2026-11-11#2"]);
    expect(itemsOn(items, "2026-11-12").map((i) => i.id)).toEqual(["2026-11-11#3"]);
  });

  test("标题取第一个平台的，平台都在", () => {
    const i = item({ copy: { douyin: { title: "抖音标题", desc: "" }, channels: { title: "视频号标题", desc: "" } } });
    expect(i.title).toBe("抖音标题");
    expect(Object.keys(i.copy)).toEqual(["douyin", "channels"]);
  });
});

describe("重做和版本", () => {
  test("还没发出去的都能重做，发出去一个平台就不行", () => {
    expect(canRedo(item({ status: "review" }))).toBe(true);
    expect(canRedo(item({ status: "confirmed", posts: { douyin: { status: "planned" } } }))).toBe(true);
    expect(canRedo(item({ status: "failed", posts: {} }))).toBe(true);
    expect(canRedo(item({ status: "confirmed", posts: { douyin: { status: "posted" } } }))).toBe(false);
    expect(canRedo(item({ status: "planned" }))).toBe(false);
    expect(canRedo(item({ status: "posting", posts: { douyin: { status: "planned" } } }))).toBe(false);
  });

  test("确认的是哪一版", () => {
    expect(versionLine(item({ status: "confirmed", confirmedVersion: "v003", latestVersion: "v003" }))).toBe("确认的是第 3 版");
    expect(versionLine(item({ status: "confirmed", confirmedVersion: "v001", latestVersion: "v003" }))).toBe("确认的是第 1 版（最新是第 3 版）");
    expect(versionLine(item({ status: "review", latestVersion: "v003" }))).toBe("最新是第 3 版");
    expect(versionLine(item({}))).toBe("");
  });
});

describe("看板的 tab 和日期", () => {
  test("排期 tab 的角标：要你处理的条数（确认、重发、重做）", () => {
    const items = [
      item({ id: "a", status: "review" }),
      item({ id: "b", status: "failed", posts: { douyin: { status: "failed" } } }),
      item({ id: "c", status: "posted", posts: { douyin: { status: "posted" } } }),
      item({ id: "d", status: "confirmed" }),
    ];
    expect(needsYou(items, false)).toBe(2);
    // 自动发布开着，等确认的不算
    expect(needsYou(items, true)).toBe(1);
  });

  test("已发：有一个平台发出去就算，新的在前", () => {
    const items = [
      item({ id: "old", postAt: "2026-11-10T12:00", status: "posted", posts: { douyin: { status: "posted" } } }),
      item({ id: "half", postAt: "2026-11-11T12:00", status: "failed", posts: { douyin: { status: "failed" }, channels: { status: "posted" } } }),
      item({ id: "none", postAt: "2026-11-12T12:00", status: "failed", posts: { douyin: { status: "failed" } } }),
      item({ id: "todo", postAt: "2026-11-13T12:00", status: "confirmed" }),
    ];
    expect(postedItems(items).map((i) => i.id)).toEqual(["half", "old"]);
  });

  test("一周 7 天从昨天起，翻一页挪 7 天", () => {
    const now = new Date(2026, 10, 12, 15, 0);
    expect(weekDays(now, 0).map((d) => d.date)).toEqual(["2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17"]);
    expect(weekDays(now, 0)[1].weekday).toBe("周四");
    expect(weekDays(now, 1)[0].date).toBe("2026-11-18");
    expect(weekDays(now, -1)[0].date).toBe("2026-11-04");
  });

  test("接下来：明天起 n 天", () => {
    const now = new Date(2026, 10, 30, 9, 0);
    expect(nextDays(now, 3).map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });
});

test("账号卡保留零粉丝和负增长，不把缺少的快照当作零", () => {
  const { stats } = toDetail({ stats: {
    channels: { viewsTotal: 1234567, followers: 0, followersDelta30d: -8, best: [{ title: "分家", views: 210000 }] },
    douyin: { loading: true },
  } });
  expect(stats.channels).toMatchObject({ viewsTotal: 1234567, followers: 0, followersDelta30d: -8 });
  expect(stats.channels.best[0].views).toBe(210000);
  expect(stats.douyin).toMatchObject({ loading: true, followers: null, followersDelta30d: null });
});
