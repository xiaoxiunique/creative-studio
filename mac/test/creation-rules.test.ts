import { OTHER_TAB, inTab, projectTabs } from "../src/renderer/src/creation/rules";
import { draftProblem, parseTags, youtubeTagsLength } from "../src/renderer/src/creation/rules";
import { describe, expect, test } from "bun:test";
import {
  audience, builtElsewhere, finalState, previewAfterTitle, stageText, chatRows, composeMessage, dayGroup, deltaText, etaText, latestResultId, mergedRuns,
  addQuote, compareTime, frameQuote, frameStep, PAGE_SIZE, quoteKey, quoteTarget, segmentAt, segmentQuote, platformBadge, projectPreview, platformColor, platformLabel, PLATFORMS, publishIntent, relativeTime, seconds,
  splitAttachments, titleName, titleRange, took, versionNumber, versionTitle, visibleRuns,
} from "../src/renderer/src/creation/rules";
import type { CreationPublication, CreationRun, CreationVersion, RunStatus } from "../src/renderer/src/creation/types";

// 照 iOSTests/CreationChatTests.swift、CreationFormatTests.swift、PublishInChatTests.swift、
// CreationAttachmentTests.swift 翻过来（只翻纯规则那些）

function run(id: string, status: RunStatus, ack = ""): CreationRun {
  return {
    id, kind: "feedback", text: `t-${id}`, quotes: [], mergedFrom: [], status, ack,
    stage: null, progress: 0.1, etaSeconds: 60, changes: [], reply: "", version: null, durationDelta: null,
    error: null, retryable: false, startedAt: "2026-10-28T10:00:00.000Z", endedAt: null,
  };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("CreationChatTests", () => {
  test("rows ordering and superseded", () => {
    const rows = chatRows([run("a", "superseded", "好"), run("b", "starting"), run("c", "done", "行")]);
    expect(ids(rows)).toEqual([
      "mine-a", "ack-a", "superseded-a",
      "mine-b", "card-b",
      "mine-c", "ack-c", "card-c",
    ]);
  });

  test("only newest result gets actions", () => {
    expect(latestResultId([run("a", "done"), run("b", "replied"), run("c", "done"), run("d", "working")])).toBe("c");
    expect(latestResultId([run("a", "failed")])).toBeNull();
  });

  test("versions built outside the app show as results in time order", () => {
    const mine = { ...run("a", "done"), version: "v001", startedAt: "2026-11-04T07:00:00.000Z" };
    const versions: CreationVersion[] = [
      { version: "v002", created: "2026-11-04 15:40:24", note: "03→04 黑场缩短", duration: 30,
        outputs: ["builds/v002/x.mp4"], images: [], docs: [], segments: [], final: false },
      { version: "v001", created: "2026-11-04 15:01:00", note: "", duration: 30,
        outputs: ["builds/v001/x.mp4"], images: [], docs: [], segments: [], final: false },
    ];
    const built = builtElsewhere(versions, [mine], "Asia/Shanghai");
    expect(built.map((r) => r.version)).toEqual(["v002"]); // v001 already has its run
    expect(built[0].status).toBe("done");
    expect(built[0].changes).toEqual(["03→04 黑场缩短"]);
    expect(built[0].startedAt).toBe("2026-11-04T07:40:24.000Z");

    const all = mergedRuns([mine], built);
    // No message of the user's for a version made on the computer, only its card.
    expect(ids(chatRows(all))).toEqual(["mine-a", "card-a", "card-built-v002"]);
    expect(latestResultId(all)).toBe("built-v002"); // the newest video gets 发布
  });

  test("visible runs limit", () => {
    const runs = Array.from({ length: 120 }, (_, i) => run(String(i), "done"));
    expect(visibleRuns(runs, 50).map((r) => r.id)[0]).toBe("70");
    expect(visibleRuns(runs, 50).length).toBe(50);
    expect(visibleRuns(runs.slice(0, 3), 50).length).toBe(3);
    expect(PAGE_SIZE).toBe(50);
  });

  test("eta text", () => {
    const start = new Date(1000 * 1000);
    const at = (s: number) => new Date(start.getTime() + s * 1000);
    expect(etaText(60, start, at(15))).toBe("约 45 秒");
    expect(etaText(200, start, start)).toBe("约 3 分钟");
    expect(etaText(60, start, at(61))).toBe("快好了");
    expect(etaText(null, start, start)).toBe("");
  });

  test("publish took from confirm to published", () => {
    expect(took("2026-11-04T06:30:08.001Z", "2026-11-04T06:30:55.195Z")).toBe("耗时 47 秒");
    expect(took("2026-11-04T02:02:37.336Z", "2026-11-04T02:10:21.711Z")).toBe("耗时 7 分 44 秒");
    expect(took("2026-11-04T02:02:00.000Z", "2026-11-04T02:04:00.000Z")).toBe("耗时 2 分钟");
    expect(took(null, "2026-11-04T02:04:00.000Z")).toBeNull();
    expect(took("2026-11-04T02:04:00.000Z", null)).toBeNull();
  });
});

describe("CreationFormatTests", () => {
  test("relative time like WeChat", () => {
    // 2026-10-28 (Wed) 14:00 in Shanghai.
    const now = new Date("2026-10-28T06:00:00.000Z");
    const rel = (s: string) => relativeTime(s, now, "Asia/Shanghai");
    expect(rel("2026-10-28T05:59:30.000Z")).toBe("刚刚");
    expect(rel("2026-10-28T02:42:00.000Z")).toBe("10:42");
    expect(rel("2026-10-27T12:00:00.000Z")).toBe("昨天");
    expect(rel("2026-10-26T04:00:00.000Z")).toBe("周一");
    expect(rel("2026-10-20T04:00:00.000Z")).toBe("10/20");
    expect(rel("2025-10-20T04:00:00.000Z")).toBe("2025/10/20");
    expect(rel("garbage")).toBe("");
  });

  test("a project that never had activity shows no time", () => {
    // amux sends the epoch for a project with no runs or versions yet
    expect(relativeTime("1970-01-01T00:00:00.000Z", new Date("2026-11-04T12:00:00.000Z"), "Asia/Shanghai")).toBe("");
  });

  test("version number and duration", () => {
    expect(versionNumber("v012")).toBe(12);
    expect(versionNumber("latest")).toBeNull();
    expect(versionTitle("v012")).toBe("第 12 版");
    expect(seconds(28.44)).toBe("0:28");
    expect(seconds(734.1)).toBe("12:14");
    expect(seconds(59.6)).toBe("1:00");
    expect(seconds(3725)).toBe("1:02:05");
    expect(seconds(null)).toBe("");
    expect(seconds(0)).toBe("");
  });

  test("duration delta text", () => {
    expect(deltaText(-1.83)).toBe("短了 1.8 秒");
    expect(deltaText(2.0)).toBe("长了 2.0 秒");
    expect(deltaText(0.01)).toBeNull();
    expect(deltaText(null)).toBeNull();
  });
});

describe("PublishInChatTests", () => {
  const runAt = (id: string, at: string): CreationRun => ({
    ...run(id, "done"), text: "改", progress: 1, etaSeconds: null, version: "v001", startedAt: at,
  });

  function publication(id: string, created: string, entries: CreationPublication["entries"], status: CreationPublication["status"] = "drafted"): CreationPublication {
    return {
      id, version: "v001", platform: "xiaohongshu", accountId: "a", nickname: "全占", status,
      title: "t", desc: "d", noteId: null, url: null, error: null, createdAt: created,
      publishStartedAt: null, publishedAt: null, ...(entries ? { entries } : {}),
    };
  }

  const entry = (kind: string, at: string, text = "", title = "") => ({ kind, text, title, desc: "", at });

  test("publication turns interleave with runs by time", () => {
    const runs = [runAt("r1", "2026-10-31T01:00:00.000Z"), runAt("r2", "2026-10-31T03:00:00.000Z")];
    const p = publication("p1", "2026-10-31T02:00:00.000Z", [
      entry("request", "2026-10-31T02:00:00.000Z", "发到小红书"),
      entry("draft", "2026-10-31T02:00:30.000Z", "", "一"),
      entry("request", "2026-10-31T02:01:00.000Z", "短一点"),
      entry("draft", "2026-10-31T02:01:30.000Z", "", "二"),
    ]);
    expect(ids(chatRows(runs, [p]))).toEqual([
      "mine-r1", "card-r1",
      "pub-request-p1-0", "pub-old-p1-1", "pub-request-p1-2", "pub-live-p1",
      "mine-r2", "card-r2",
    ]);
  });

  test("only the newest draft is live and drafting shows a live card", () => {
    const p = publication("p1", "2026-10-31T02:00:00.000Z", [entry("request", "2026-10-31T02:00:00.000Z", "发")], "drafting");
    expect(ids(chatRows([], [p]))).toEqual(["pub-request-p1-0", "pub-live-p1"]);
  });

  test("the last draft greys out once a revision is asked", () => {
    const p = publication("p1", "2026-10-31T02:00:00.000Z", [
      entry("request", "2026-10-31T02:00:00.000Z", "发"),
      entry("draft", "2026-10-31T02:00:30.000Z", "", "一"),
      entry("request", "2026-10-31T02:01:00.000Z", "短一点"),
    ], "drafting");
    expect(ids(chatRows([], [p]))).toEqual(["pub-request-p1-0", "pub-old-p1-1", "pub-request-p1-2", "pub-live-p1"]);
  });

  test("old records without turns show one card", () => {
    const p = publication("p1", "2026-10-31T02:00:00.000Z", null, "published");
    expect(ids(chatRows([], [p]))).toEqual(["pub-live-p1"]);
  });

  test("saying publish starts one", () => {
    expect(publishIntent("发到小红书")).not.toBeNull();
    expect(publishIntent("把这一版发布到小红书，用全占")).not.toBeNull();
    expect(publishIntent("发小红书吧")).not.toBeNull();
    expect(publishIntent("参考小红书的风格改一下")).toBeNull();
    expect(publishIntent("节奏再快一点")).toBeNull();
  });

  test("saying which platform picks it", () => {
    expect(publishIntent("发到视频号")).toBe("channels");
    expect(publishIntent("发视频号吧")).toBe("channels");
    expect(publishIntent("把这一版发布到小红书")).toBe("xiaohongshu");
    expect(publishIntent("参考视频号的风格改一下")).toBeNull();
    expect(publishIntent("发到B站")).toBe("bilibili");
    expect(publishIntent("投个 b站吧")).toBe("bilibili");
    expect(publishIntent("发布到哔哩哔哩")).toBe("bilibili");
    expect(publishIntent("发 bilibili")).toBe("bilibili");
    expect(publishIntent("参考B站的风格改一下")).toBeNull();
    expect(publishIntent("发到 YouTube")).toBe("youtube");
    expect(publishIntent("投油管吧")).toBe("youtube");
    expect(publishIntent("发布到youtube")).toBe("youtube");
    expect(publishIntent("投视频号")).not.toBeNull();
    expect(publishIntent("发到抖音")).toBe("douyin");
    expect(publishIntent("这一版发抖音")).toBe("douyin");
    expect(publishIntent("学学抖音的剪法")).toBeNull();
  });

  test("each platform has its words and rules", () => {
    expect(platformLabel("channels")).toBe("视频号");
    expect(platformLabel("xiaohongshu")).toBe("小红书");
    expect(titleRange("channels")).toEqual({ min: 6, max: 16 });
    expect(titleRange("xiaohongshu")).toEqual({ min: 1, max: 20 });
    expect(titleName("channels")).toBe("短标题");
    expect(platformLabel("douyin")).toBe("抖音");
    expect(platformBadge("douyin")).toBe("抖");
    expect(titleRange("douyin")).toEqual({ min: 1, max: 30 });
    expect(titleName("douyin")).toBe("标题");
    expect(PLATFORMS).toEqual(["xiaohongshu", "channels", "douyin", "bilibili", "youtube", "kuaishou", "toutiao", "weibo"]);
    expect([platformLabel("kuaishou"), platformLabel("toutiao"), platformLabel("weibo")]).toEqual(["快手", "今日头条", "微博"]);
    expect([platformBadge("kuaishou"), platformBadge("toutiao"), platformBadge("weibo")]).toEqual(["快", "头", "微"]);
    expect(platformColor("kuaishou")).toBe("#ff4906");
    expect(titleRange("toutiao")).toEqual({ min: 1, max: 30 });
    // 快手、微博：标题和正文合成一段，整段算字数
    expect(draftProblem("kuaishou", "标题", "字".repeat(497))).toBeNull();
    expect(draftProblem("kuaishou", "标题", "字".repeat(498))).toContain("500");
    expect(draftProblem("weibo", "标题", "字".repeat(1500))).toBeNull();
    expect(platformLabel("youtube")).toBe("YouTube");
    expect(platformBadge("youtube")).toBe("Y");
    expect(platformColor("youtube")).toBe("#ff0033");
    expect(titleRange("youtube")).toEqual({ min: 1, max: 100 });
    expect(platformLabel("bilibili")).toBe("哔哩哔哩");
    expect(platformBadge("bilibili")).toBe("B");
    expect(platformColor("bilibili")).toBe("#00a1d6");
    expect(titleRange("bilibili")).toEqual({ min: 1, max: 80 });
  });

  test("who sees a post", () => {
    const p = publication("p1", "2026-10-31T02:00:00.000Z", null, "published");
    expect(audience(p)).toBe("仅自己可见");
    expect(audience({ ...p, platform: "channels" })).toBe("公开"); // 视频号 has no private posts
    expect(audience({ ...p, platform: "douyin" })).toBe("仅自己可见"); // 抖音 is private unless a 运营 plan posts it
    expect(audience({ ...p, platform: "xiaohongshu", public: true })).toBe("公开");
    // 现在每条都公开发：服务端带了 audience 就照它，盖过老规则
    expect(audience({ ...p, platform: "douyin", audience: "public" })).toBe("公开");
    expect(audience({ ...p, platform: "bilibili", audience: "public" })).toBe("公开");
  });

  // 不在 Swift 测试里：PublishCards.swift 的平台色，换成 CSS 颜色
  test("platform colors", () => {
    expect(platformColor("xiaohongshu")).toBe("#ff2442");
    expect(platformColor("channels")).toBe("#fa9921");
    expect(platformColor("douyin")).toBe("#008c99");
    expect(platformBadge("xiaohongshu")).toBe("书");
    expect(platformBadge("channels")).toBe("视");
  });
});

describe("CreationAttachmentTests", () => {
  // testUploadingBlocksSendThenPathRidesInTheText / testAttachmentAloneCanBeSent 里 composedText 的部分
  test("path rides in the text", () => {
    expect(composeMessage("参考这个节奏", ["/v/.cr/uploads/1-ab.mov"])).toBe("参考这个节奏\n/v/.cr/uploads/1-ab.mov");
    expect(composeMessage("", ["/v/.cr/uploads/2-cd.jpg"])).toBe("/v/.cr/uploads/2-cd.jpg");
    expect(composeMessage("  节奏加快 \n", [])).toBe("节奏加快");
  });

  test("sent text splits out uploaded files", () => {
    const sent = "参考这个节奏\n/Users/x/video/.cr/uploads/1793252188028-2faf7a.mp4\n/Users/x/video/.cr/uploads/2-cd.jpg";
    const parts = splitAttachments(sent);
    expect(parts.text).toBe("参考这个节奏");
    expect(parts.files).toEqual([
      { name: "1793252188028-2faf7a.mp4", kind: "video" },
      { name: "2-cd.jpg", kind: "image" },
    ]);
  });

  test("only upload path lines are taken out", () => {
    const sent = "看看 /tmp/a.mp4 这个\n/Users/x/projects/demo/out.mp4\n/Users/x/video/.cr/uploads/3.mov";
    const parts = splitAttachments(sent);
    expect(parts.text).toBe("看看 /tmp/a.mp4 这个\n/Users/x/projects/demo/out.mp4");
    expect(parts.files.map((f) => f.name)).toEqual(["3.mov"]);
  });
});

// CreationAttachmentTests.testProjectRowPreviewTagsMedia
test("项目列表的最后一句：发出的媒体显示成 [视频] / [图片]", () => {
  expect(projectPreview("看这个\n/v/.cr/uploads/1.mp4")).toBe("[视频] 看这个");
  expect(projectPreview("/v/.cr/uploads/2.jpg")).toBe("[图片]");
  expect(projectPreview("只有字")).toBe("只有字");
});

test("逐帧按帧率走，取不到按 30fps", () => {
  expect(frameStep(25)).toBeCloseTo(0.04);
  expect(frameStep(null)).toBeCloseTo(1 / 30);
  expect(frameStep(0)).toBeCloseTo(1 / 30);
});

describe('版本对比', () => {
  test('进度按长片算，左右任一短片停在最后一帧', () => {
    expect(compareTime(8, 5, 10)).toEqual({ duration: 10, position: 8, left: 5, right: 8 });
    expect(compareTime(8, 10, 5)).toEqual({ duration: 10, position: 8, left: 8, right: 5 });
  });

  test('跨过短片片尾再退一帧，重新对齐同一时刻', () => {
    const at = 5 - frameStep(25);
    expect(compareTime(at, 5, 10)).toEqual({ duration: 10, position: at, left: at, right: at });
  });

  test('越过首尾时截断，单边无视频也可定位', () => {
    expect(compareTime(-1, 6, 6)).toEqual({ duration: 6, position: 0, left: 0, right: 0 });
    expect(compareTime(8, 0, 6)).toEqual({ duration: 6, position: 6, left: 0, right: 6 });
  });
});

describe("dayGroup", () => {
  test("项目列表按 今天 / 昨天 / 更早 分组，按所在时区的日历日；没有时间的算更早", () => {
    const now = new Date("2026-11-04T12:00:00.000Z"); // 上海 20:00
    const g = (iso: string) => dayGroup(iso, now, "Asia/Shanghai");
    expect(g("2026-11-03T16:30:00.000Z")).toBe("今天"); // 上海 11-04 00:30
    expect(g("2026-11-03T15:30:00.000Z")).toBe("昨天"); // 上海 11-03 23:30
    expect(g("2026-11-02T15:30:00.000Z")).toBe("更早");
    expect(g("1970-01-01T00:00:00.000Z")).toBe("更早");
  });
});

describe("B 站的标签和字数", () => {
  test("标签：空格、逗号、顿号都能分开；去掉 #、空的和重复的", () => {
    expect(parseTags("#AI 编程，教程、AI  新手")).toEqual(["AI", "编程", "教程", "新手"]);
    expect(parseTags("   ")).toEqual([]);
  });

  test("B 站要 1–10 个标签、每个不超过 20 字；简介最多 2000 字；别的平台不看标签", () => {
    expect(draftProblem("bilibili", "标题", "简介", [])).toBe("标签要 1–10 个");
    expect(draftProblem("bilibili", "标题", "简介", Array.from({ length: 11 }, (_, i) => `t${i}`))).toBe("标签要 1–10 个");
    expect(draftProblem("bilibili", "标题", "简介", ["一".repeat(21)])).toBe(`标签「${"一".repeat(21)}」超过 20 个字`);
    expect(draftProblem("bilibili", "标题", "字".repeat(1500), ["AI"])).toBeNull();
    expect(draftProblem("bilibili", "标题", "字".repeat(2001), ["AI"])).toBe("简介太长了（最多 2000 字）");
    expect(draftProblem("douyin", "标题", "简介", [])).toBeNull();
    expect(draftProblem("xiaohongshu", "标题", "字".repeat(1001))).toBe("正文太长了（最多 1000 字）");
  });
});

describe("YouTube 的标签和字数", () => {
  test("标签可以不填；总长按 YouTube 算（每个的字数，含空格的 +2，之间算逗号）不超过 500；说明最多 5000 字", () => {
    expect(youtubeTagsLength(["AI", "新手 入门"])).toBe(2 + (5 + 2) + 1);
    expect(draftProblem("youtube", "标题", "说明", [])).toBeNull();
    expect(draftProblem("youtube", "标题", "字".repeat(5000), ["AI"])).toBeNull();
    expect(draftProblem("youtube", "标题", "字".repeat(5001), [])).toBe("说明太长了（最多 5000 字）");
    expect(draftProblem("youtube", "标题", "说明", Array.from({ length: 90 }, (_, i) => `tag${i}x`))).toBe("标签加起来太长了（最多 500 字）");
    expect(draftProblem("youtube", "a<b", "说明", [])).toBe("标题里不能有 < 或 >");
    expect(draftProblem("youtube", "标题", "a>b", [])).toBe("说明里不能有 < 或 >");
    expect(draftProblem("youtube", "标题", "说明", ["a<b"])).toBe("标签里不能有 < 或 >");
  });

  test("YouTube 的标签按逗号 / 顿号 / 换行分开（标签里可以有空格）；B 站照旧按空格也分", () => {
    expect(parseTags("AI tutorial, 新手入门，#Claude Code\nAI tutorial", "youtube")).toEqual(["AI tutorial", "新手入门", "Claude Code"]);
    expect(parseTags("AI tutorial 新手", "bilibili")).toEqual(["AI", "tutorial", "新手"]);
  });
});

// 照 MaterialRef.swift 的 quote(at:)：片段指向它的源文件，此刻是成片里的一帧
describe("引用", () => {
  const s3 = { id: "s03", t0: 4, dur: 2.5, change: "changed", file: "segments/s03.mp4" };
  const version: CreationVersion = {
    version: 'v003', created: '', note: '', outputs: ['a.mp4', 'b.mp4'], images: [], docs: [], segments: [s3], final: false,
  };

  test('点时刻定位到被引用的成片和原始时间，不用四舍五入的标签', () => {
    const q = frameQuote('v003', 'b.mp4', 7.26);
    expect(quoteTarget(q, [{ ...version, version: 'v004' }, version])).toEqual({ version: 'v003', output: 'b.mp4', at: 7.26 });
    expect(quoteTarget({ ...q, at: 0, file: null }, [version])).toEqual({ version: 'v003', output: 'a.mp4', at: 0 });
  });

  test('点片段定位到段首，不把源码当成片；缺时间时按段 ID 查', () => {
    const q = segmentQuote('v003', s3);
    const target = { version: 'v003', output: 'a.mp4', at: 4 };
    expect(quoteTarget(q, [version])).toEqual(target);
    expect(quoteTarget({ ...q, t0: null }, [version])).toEqual(target);
  });

  test('版本、成片或定位信息失效时不跳转到别处', () => {
    const q = frameQuote('v003', 'b.mp4', 4);
    expect(quoteTarget(q, [])).toBeNull();
    expect(quoteTarget(q, [{ ...version, outputs: ['a.mp4'] }])).toBeNull();
    expect(quoteTarget({ ...q, at: null }, [version])).toBeNull();
    expect(quoteTarget({ ...segmentQuote('v003', s3), t0: null, segment: 'gone' }, [version])).toBeNull();
    expect(quoteTarget(segmentQuote('v003', s3), [{ ...version, outputs: [] }])).toBeNull();
  });
  test("片段带起止时间和源文件，此刻带时间和成片", () => {
    expect(segmentQuote("v003", s3)).toEqual({
      kind: "segment", version: "v003", label: "s03 · v003", segment: "s03", t0: 4, t1: 6.5, file: "segments/s03.mjs",
    });
    expect(frameQuote("v003", "out/final.mp4", 7.26)).toEqual({ kind: "frame", version: "v003", label: "成片 7.3s · v003", at: 7.26, file: "out/final.mp4" });
  });

  test("同一处只引用一次；同一成片的不同时刻各算一处", () => {
    const a = segmentQuote("v003", s3);
    expect(addQuote([a], segmentQuote("v003", s3))).toEqual([a]);
    expect(addQuote([a], segmentQuote("v002", s3))).toHaveLength(2);
    const f = frameQuote("v003", "out/final.mp4", 1);
    expect(addQuote([f], frameQuote("v003", "out/final.mp4", 2))).toHaveLength(2);
    expect(quoteKey(f)).toBe(quoteKey({ ...f, image: "data:image/jpeg;base64,xx" }));
  });

  test("某一刻落在哪一段：起点算这一段，终点算下一段，超出范围没有", () => {
    const segs = [{ id: "s01", t0: 0, dur: 4, change: "same" }, s3];
    expect(segmentAt(segs, 0)?.id).toBe("s01");
    expect(segmentAt(segs, 3.99)?.id).toBe("s01");
    expect(segmentAt(segs, 4)?.id).toBe("s03");
    expect(segmentAt(segs, 6.5)).toBeUndefined();
  });
});

describe("定稿是哪一版", () => {
  const v = (version: string, final = false) => ({ version, created: "", note: "", outputs: [], images: [], docs: [], segments: [], final }) as CreationVersion;
  const ops = (confirmedVersion: string | null) => ({ plan: "qz", postAt: "21:45", nickname: "全占说", confirmedVersion });
  test("运营的条目以运营确认的那一版为准", () => {
    expect(finalState({ finalVersion: "v001" }, [v("v003"), v("v002"), v("v001", true)], ops("v003"))).toEqual({ version: "v003", stale: false });
  });
  test("普通项目：定稿不是最新一版时说有更新", () => {
    expect(finalState({ finalVersion: "v001" }, [v("v003"), v("v002"), v("v001", true)], null)).toEqual({ version: "v001", stale: true });
    expect(finalState({ finalVersion: null }, [v("v002", true), v("v001")], null)).toEqual({ version: "v002", stale: false });
  });
  test("运营的条目还没确认（或在重做）：没有定稿，不拿项目自己的旧定稿冒充", () => {
    expect(finalState({ finalVersion: "v001" }, [v("v002"), v("v001", true)], ops(null))).toEqual({ version: null, stale: false });
  });
  test("没有定稿", () => {
    expect(finalState({ finalVersion: null }, [v("v001")], null)).toEqual({ version: null, stale: false });
  });
});

describe("对话里少些重复和噪音", () => {
  const create = (id: string, status: RunStatus, startedAt: string): CreationRun => ({ ...run(id, status), kind: "create", text: "尼斯湖水怪\n\n10–20 分钟…", startedAt });
  test("同一个项目第二次起的 create，用户那段收起来", () => {
    const rows = chatRows([create("a", "interrupted", "2026-11-12T01:00:00Z"), create("b", "interrupted", "2026-11-12T02:00:00Z"), create("c", "done", "2026-11-12T03:00:00Z")]);
    const mine = rows.filter((r) => r.kind === "mine") as { kind: "mine"; run: CreationRun; collapsed?: boolean }[];
    expect(mine.map((r) => [r.run.id, r.collapsed ?? false])).toEqual([["a", false], ["b", true], ["c", true]]);
  });
  test("后来成功了，之前中断的那张卡就不再显示", () => {
    const rows = chatRows([{ ...run("a", "interrupted"), startedAt: "2026-11-12T01:00:00Z" }, { ...run("b", "done"), startedAt: "2026-11-12T02:00:00Z" }]);
    expect(rows.filter((r) => r.kind === "card").map((r) => (r as { run: CreationRun }).run.id)).toEqual(["b"]);
    expect(rows.some((r) => r.kind === "mine" && r.run.id === "a")).toBe(true);
  });
  test("还没恢复的失败留着", () => {
    const rows = chatRows([{ ...run("a", "done"), startedAt: "2026-11-12T01:00:00Z" }, { ...run("b", "failed"), startedAt: "2026-11-12T02:00:00Z" }]);
    expect(rows.filter((r) => r.kind === "card").map((r) => (r as { run: CreationRun }).run.id)).toEqual(["a", "b"]);
  });
  test("AI 的英文复述（bp 原话）不显示", () => {
    const rows = chatRows([{ ...run("a", "working", "Waiting for the scheduled check."), startedAt: "2026-11-12T01:00:00Z" }, { ...run("b", "working", "先把配图补上"), startedAt: "2026-11-12T02:00:00Z" }]);
    expect(rows.filter((r) => r.kind === "ack").map((r) => (r as { run: CreationRun }).run.id)).toEqual(["b"]);
  });
  test("进度文字不是中文就换成默认的", () => {
    expect(stageText("Waiting for the scheduled check.", "正在处理")).toBe("正在处理");
    expect(stageText("写片段 3/9", "x")).toBe("写片段 3/9");
    expect(stageText(null, "正在理解你的要求")).toBe("正在理解你的要求");
  });
  test("列表副标题不重复标题", () => {
    expect(previewAfterTitle("尼斯湖水怪：1934 年", "尼斯湖水怪：1934 年『外科医生照片』60 年后")).toBe("『外科医生照片』60 年后");
    expect(previewAfterTitle("黄金 12 分钟", "我觉得可以换一个角度")).toBe("我觉得可以换一个角度");
    expect(previewAfterTitle("做空", "做空")).toBe("");
  });
});

describe("项目列表按标签分 tab", () => {
  const p = (name: string, tags?: string[]) => ({ name, tags }) as never;
  const list = [p("a", ["全占说"]), p("b", ["儿童英语对话"]), p("c", ["全占说"]), p("d"), p("e", [])];

  test("全部在最前，标签按项目多少排，没标签的归「其他」放最后", () => {
    expect(projectTabs(list)).toEqual([
      { id: "", label: "全部", count: 5 },
      { id: "全占说", label: "全占说", count: 2 },
      { id: "儿童英语对话", label: "儿童英语对话", count: 1 },
      { id: OTHER_TAB, label: "其他", count: 2 },
    ]);
  });
  test("一个标签都没有就不分 tab", () => {
    expect(projectTabs([p("d"), p("e", [])])).toEqual([]);
  });
  test("按 tab 筛：全部 / 某个标签 / 其他", () => {
    expect(list.filter((x) => inTab(x, "")).length).toBe(5);
    expect(list.filter((x) => inTab(x, "全占说")).map((x: { name: string }) => x.name)).toEqual(["a", "c"]);
    expect(list.filter((x) => inTab(x, OTHER_TAB)).map((x: { name: string }) => x.name)).toEqual(["d", "e"]);
  });
});

test("自动补做只增加系统行，保留进度卡和后续用户要求", () => {
  const auto = { ...run("a", "working"), systemNotice: "上一轮未出片，已自动重试" };
  const rows = chatRows([auto, run("b", "starting")]);
  expect(ids(rows)).toEqual(["system-a", "card-a", "mine-b", "card-b"]);
  expect(rows[0]).toEqual({ kind: "system", id: "system-a", text: auto.systemNotice });
});
