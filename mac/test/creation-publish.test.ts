import { describe, expect, test } from "bun:test";
import {
  draftNumber, draftProblem, editingDraft, latestVideoVersion, noAccountsText, publicationLabel, publicationLine,
  publishedNote, publishStateLabel, routeMessage, stageCover, versionCover, visiblePublications,
} from "../src/renderer/src/creation/rules";
import { toDetail, type CreationPublication, type CreationRun, type CreationVersion, type PublicationStatus } from "../src/renderer/src/creation/types";

// 发布的纯规则：hub 的 check_draft_for、PublishCards.swift / PublicationList.swift 的文案、
// CreationChatView.swift 的 editingDraft / latestVideoVersion / send 分流，
// 外加 iOSTests/CreationPublishTests.swift 里与界面无关的用例

function pub(id: string, status: PublicationStatus, extra: Partial<CreationPublication> = {}): CreationPublication {
  return {
    id, version: "v002", platform: "xiaohongshu", accountId: "xiaohongshu:a", nickname: "全占", status,
    title: "十个技巧", desc: "正文", noteId: null, url: null, error: null, createdAt: "2026-10-31T02:00:00.000Z",
    publishStartedAt: null, publishedAt: null, ...extra,
  };
}

function version(v: string, outputs: string[] = [], images: string[] = []): CreationVersion {
  return { version: v, created: "2026-10-31 10:00:00", note: "", outputs, images, docs: [], segments: [], final: false };
}

const ALL: PublicationStatus[] = ["drafting", "drafted", "draftfailed", "publishing", "published", "failed", "unknown"];

describe("草稿检查（hub check_draft_for）", () => {
  test("草稿字数按平台规则", () => {
    expect(draftProblem("channels", "短标题", "d")).toBe("短标题要 6–16 个字");
    expect(draftProblem("douyin", "字".repeat(30), "d")).toBeNull();
    expect(draftProblem("douyin", "字".repeat(31), "d")).toBe("标题要 1–30 个字");
    expect(draftProblem("xiaohongshu", "好", "字".repeat(1001))).toBe("正文太长了（最多 1000 字）");
  });

  test("标题先去掉首尾空白再数，按字符数（emoji 算一个）", () => {
    expect(draftProblem("xiaohongshu", "   ", "")).toBe("标题要 1–20 个字");
    expect(draftProblem("channels", "  六个字的标题  ", "")).toBeNull();
    expect(draftProblem("channels", "🎉".repeat(6), "")).toBeNull();
    expect(draftProblem("xiaohongshu", "字".repeat(20), "")).toBeNull();
    expect(draftProblem("xiaohongshu", "字".repeat(21), "")).toBe("标题要 1–20 个字");
    expect(draftProblem("channels", "字".repeat(17), "")).toBe("短标题要 6–16 个字");
  });

  test("正文正好 1000 字可以，标题错先说标题", () => {
    expect(draftProblem("douyin", "好", "字".repeat(1000))).toBeNull();
    expect(draftProblem("douyin", "", "字".repeat(1001))).toBe("标题要 1–30 个字");
  });
});

describe("状态文案", () => {
  test("卡片标题上的状态（PublishLiveCard）", () => {
    expect(publishStateLabel(pub("p", "drafting"))).toEqual({ text: "起草中", tone: "plain" });
    expect(publishStateLabel(pub("p", "drafted"))).toEqual({ text: "草稿", tone: "plain" });
    expect(publishStateLabel(pub("p", "draftfailed"))).toEqual({ text: "没写出文案", tone: "bad" });
    expect(publishStateLabel(pub("p", "publishing"))).toEqual({ text: "发布中", tone: "plain" });
    expect(publishStateLabel(pub("p", "published"))).toEqual({ text: "已发布", tone: "ok" });
    expect(publishStateLabel(pub("p", "failed"))).toEqual({ text: "没发成", tone: "bad" });
    expect(publishStateLabel(pub("p", "unknown"))).toEqual({ text: "结果不明", tone: "warn" });
  });

  // CreationPublishTests.testPublicationLabels
  test("发布记录里的状态（PublicationList）", () => {
    expect(ALL.map(publicationLabel)).toEqual(["起草中", "待确认", "没写出文案", "发布中", "已发布", "没发成", "结果不明"]);
  });

  test("记录一行：平台 · 账号 · 状态，已发布带受众和耗时", () => {
    expect(publicationLine(pub("p", "drafted"))).toBe("小红书 · 全占 · 待确认");
    expect(publicationLine(pub("p", "published", {
      publishStartedAt: "2026-10-31T02:00:00.000Z", publishedAt: "2026-10-31T02:00:47.000Z",
    }))).toBe("小红书 · 全占 · 已发布（仅自己可见） · 耗时 47 秒");
    expect(publicationLine(pub("p", "published", { platform: "channels", nickname: "yryic" }))).toBe("视频号 · yryic · 已发布（公开）");
  });

  test("已发布卡片的一行：受众、几点发布、耗时", () => {
    const done = pub("p", "published", { publishStartedAt: "2026-10-31T02:00:00.000Z", publishedAt: "2026-10-31T02:07:44.000Z" });
    expect(publishedNote(done, "Asia/Shanghai")).toBe("🔒 仅自己可见 · 10:07 发布 · 耗时 7 分 44 秒");
    expect(publishedNote(pub("p", "published", { platform: "channels" }), "Asia/Shanghai")).toBe("🌐 公开");
  });

  test("旧的文案按第几稿编号", () => {
    const p = pub("p", "drafting", {
      entries: [
        { kind: "request", text: "发", title: "", desc: "", at: "2026-10-31T02:00:00.000Z" },
        { kind: "draft", text: "", title: "一", desc: "", at: "2026-10-31T02:00:30.000Z" },
        { kind: "request", text: "短一点", title: "", desc: "", at: "2026-10-31T02:01:00.000Z" },
        { kind: "draft", text: "", title: "二", desc: "", at: "2026-10-31T02:01:30.000Z" },
      ],
    });
    expect(draftNumber(p, 1)).toBe(1);
    expect(draftNumber(p, 3)).toBe(2);
  });

  test("选账号时没有账号的平台", () => {
    expect(noAccountsText("douyin")).toBe("拍板里还没有抖音账号");
    expect(noAccountsText("channels")).toBe("拍板里还没有视频号账号");
  });
});

describe("在对话里发布（CreationChatView）", () => {
  test("发布取最新有视频的版本", () => {
    expect(latestVideoVersion([version("v003"), version("v002", ["out/a.mp4"]), version("v001", ["out/b.mp4"])])).toBe("v002");
    expect(latestVideoVersion([version("v001", [], ["a.png"])])).toBeNull();
    expect(latestVideoVersion([])).toBeNull();
  });

  test("封面先找 cover 开头的图片，再退到第一张图", () => {
    expect(versionCover(version("v1", [], ["img/a.png", "img/Cover_3x4.png"]))).toBe("img/Cover_3x4.png");
    expect(versionCover(version("v1", [], ["img/a.png"]))).toBe("img/a.png");
    expect(versionCover(version("v1"))).toBeNull();
    expect(versionCover(undefined)).toBeNull();
  });

  test('舞台等详情时用列表封面，切旧版不串图，缺封面时留给骨架', () => {
    const latest = { version: 'v2', cover: 'v2/cover.jpg', created: '' };
    expect(stageCover(undefined, latest)).toBe(latest.cover);
    expect(stageCover(version('v2'), latest)).toBe(latest.cover);
    expect(stageCover(version('v2', [], ['a.png']), { ...latest, cover: null })).toBe('a.png');
    expect(stageCover(version('v1', [], ['v1/cover.jpg']), latest)).toBe('v1/cover.jpg');
    expect(stageCover(version('v1'), latest)).toBeNull();
    expect(stageCover(undefined, null)).toBeNull();
  });

  test("正在改的草稿：最新一单还在写稿 / 待确认 / 没发成，不是运营计划的，也没被关掉", () => {
    expect(editingDraft([pub("p2", "drafted"), pub("p1", "published")], null)?.id).toBe("p2");
    expect(editingDraft([pub("p2", "published"), pub("p1", "failed")], null)?.id).toBe("p1");
    for (const s of ["drafting", "draftfailed", "failed"] as const) expect(editingDraft([pub("p", s)], null)?.id).toBe("p");
    expect(editingDraft([pub("p", "publishing"), pub("q", "unknown")], null)).toBeNull();
    expect(editingDraft([pub("p", "drafted", { public: true })], null)).toBeNull();
    expect(editingDraft([pub("p", "drafted")], "p")).toBeNull();
  });

  test("发出的话：有草稿在改就改草稿，说发到哪就发布，否则照常发", () => {
    const draft = pub("p", "drafted");
    expect(routeMessage("短一点", false, draft, "v002")).toEqual({ kind: "redraft", draft });
    expect(routeMessage("发到抖音", false, draft, "v002")).toEqual({ kind: "redraft", draft });
    expect(routeMessage("短一点", true, draft, "v002")).toEqual({ kind: "send" });
    expect(routeMessage("发到抖音", false, null, "v002")).toEqual({ kind: "publish", version: "v002", platform: "douyin" });
    expect(routeMessage("发到抖音", false, null, null)).toEqual({ kind: "send" });
    expect(routeMessage("发到抖音", true, null, "v002")).toEqual({ kind: "send" });
    expect(routeMessage("节奏再快一点", false, null, "v002")).toEqual({ kind: "send" });
  });

  test("往上翻页时只排从最早显示的一轮起的发布", () => {
    const at = (id: string, startedAt: string) => ({ id, startedAt } as CreationRun);
    const runs = [at("r1", "2026-10-31T01:00:00.000Z"), at("r2", "2026-10-31T03:00:00.000Z")];
    const early = pub("a", "published", { createdAt: "2026-10-31T02:00:00.000Z" });
    const late = pub("b", "drafted", {
      createdAt: "2026-10-31T02:00:00.000Z",
      entries: [{ kind: "draft", text: "", title: "", desc: "", at: "2026-10-31T04:00:00.000Z" }],
    });
    expect(visiblePublications(runs, runs, [late, early]).map((p) => p.id)).toEqual(["b", "a"]);
    expect(visiblePublications(runs, runs.slice(1), [late, early]).map((p) => p.id)).toEqual(["b"]);
  });
});

describe("CreationPublishTests（解码）", () => {
  test("详情没有 publications 给空数组；有就原样带上", () => {
    expect(toDetail({ name: "x" }).publications).toEqual([]);
    const d = toDetail({ name: "x", publications: [pub("p1", "published", { url: "https://www.xiaohongshu.com/explore/n9" }), pub("p0", "draftfailed")] });
    expect(d.publications.map((p) => p.status)).toEqual(["published", "draftfailed"]);
    expect(d.publications[0].url).toBe("https://www.xiaohongshu.com/explore/n9");
    expect(d.publications[0].nickname).toBe("全占");
  });
});
