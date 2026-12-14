import { expect, test } from "bun:test";

// 日期、几点都按本地时间算；bun test 默认是 UTC，这里定成北京时间
process.env.TZ = "Asia/Shanghai";
import type { CronJob, CronSchedule } from "../src/shared/cron";
import { ROUTINES, backfillView, bxsView, countReplyCandidates, pocketView, stepStates } from "../src/shared/routines";

// 2026-12-11 14:00 北京时间
const NOW = new Date("2026-12-11T06:00:00Z");

const schedule = (id: string, script: string, cron: string, extra: Partial<CronSchedule> = {}): CronSchedule => ({
  id, task_id: "t", script_path: script, base_dir: script.slice(0, script.lastIndexOf("/")), cron_expr: cron, timezone: "Asia/Shanghai",
  args: "{}", enabled: true, one_shot: false, next_run_at: "2026-12-12T00:00:00Z", last_run_at: null, ...extra,
});
const job = (id: string, scheduleId: string | null, status: string, started: string, extra: Partial<CronJob> = {}): CronJob => ({
  id, schedule_id: scheduleId, status, created_at: started, started_at: started, completed_at: started, duration_ms: 1200,
  exit_code: status === "success" ? 0 : 1, error: null, logs: "", args: "{}", ...extra,
});

test("三个日常任务主题：全占科技公众号、搬小书、全占说补发快手", () => {
  expect(ROUTINES.map((r) => r.name)).toEqual(["全占科技公众号", "搬小书", "全占说补发快手"]);
});

test("定时任务按脚本路径（和参数）认到主题的每一步；补发小红书那个停掉的计划不算进补发快手", () => {
  const backfill = ROUTINES.find((r) => r.id === "kuaishou-backfill")!;
  const schedules = [
    schedule("s1", "/x/opc/hub/scripts/xhs-backfill.mjs", "0 8 * * *", { args: "{\"limit\":5}", enabled: false }),
    schedule("s2", "/x/opc/hub/scripts/xhs-backfill.mjs", "0 13 * * *", { args: "{\"to\":\"kuaishou\",\"limit\":5}" }),
  ];
  const jobs = [
    job("j1", "s2", "success", "2026-12-10T05:00:00Z"),
    job("j2", "s2", "failed", "2026-12-11T05:00:00Z", { error: "exit 1", logs: "失败：没有这个项目" }),
    job("j3", "s1", "success", "2026-11-15T00:00:00Z"),
  ];
  const view = stepStates(backfill, schedules, jobs, NOW);
  expect(view.steps).toHaveLength(1);
  expect(view.steps[0]).toMatchObject({ label: "补发 5 条到快手", enabled: true, lastRun: { status: "failed" } });
  expect(view.runs.map((run) => run.id)).toEqual(["j2", "j1"]);
  expect(view.attention).toEqual(["「补发 5 条到快手」最近一次失败：exit 1"]);
});

test("没有对上的定时任务：说清楚是哪一步没找到", () => {
  const pocket = ROUTINES.find((r) => r.id === "pocket-wx")!;
  const view = stepStates(pocket, [], [], NOW);
  expect(view.steps.every((step) => step.missing)).toBe(true);
});

const pocketQueue = [
  { id: "001", keyword: "html文件手机怎么打开", title: "html 文件手机怎么打开", status: "published", url: "http://mp/1", publishedAt: "2026-12-09T00:00:59Z", previewedAt: "x" },
  { id: "003", keyword: "放到桌面", title: "怎么把网页放到手机桌面", status: "published", url: "http://mp/3", publishedAt: "2026-12-11T00:01:05Z" },
  { id: "004", keyword: "自己做记账软件", title: "", status: "drafted", draftedAt: "2026-12-11T12:30:00Z", previewedAt: null },
  { id: "005", keyword: "网页转 App", title: "", status: "todo" },
  { id: "006", keyword: "离线网页", title: "", status: "todo" },
  { id: "007", keyword: "跳过的", title: "", status: "skipped" },
];
const pocketStats = [
  { at: "2026-12-09T03:00:00Z", id: "001", title: "html 文件手机怎么打开", window: "2h", read: 5, share: 0, collect: 0, follow: 0, sources: { 搜一搜: 5 } },
  { at: "2026-12-10T01:00:00Z", id: "001", title: "html 文件手机怎么打开", window: "24h", read: 16, share: 1, collect: 0, follow: 0, sources: { 搜一搜: 14, 聊天会话: 1, 其他: 1 } },
].map((row) => JSON.stringify(row)).join("\n");

test("全占科技：已发新的在前，今天发的算今天的产出；计划从明天起一天一篇，待发草稿排最前", () => {
  const view = pocketView(pocketQueue, pocketStats, NOW);
  expect(view.published.map((entry) => entry.title)).toEqual(["怎么把网页放到手机桌面", "html 文件手机怎么打开"]);
  expect(view.today.map((entry) => entry.title)).toEqual(["怎么把网页放到手机桌面"]);
  expect(view.plan.map((entry) => [entry.title, entry.date])).toEqual([
    ["自己做记账软件", "2026-12-12"], ["网页转 App", "2026-12-13"], ["离线网页", "2026-12-14"],
  ]);
  expect(view.attention).toEqual(["草稿「自己做记账软件」还没在 Peek 里预览过，早上 8 点发不出去"]);
});

test("全占科技的数据：每篇 2h / 24h / 72h 阅读，最新一次的分享收藏关注和主要来源；没统计到的写 —", () => {
  const stats = pocketView(pocketQueue, pocketStats + "\n坏的一行\n", NOW).stats!;
  expect(stats.columns).toEqual(["2h 阅读", "24h 阅读", "72h 阅读", "分享", "收藏", "关注", "主要来源"]);
  const first = stats.rows.find((row) => row.title === "html 文件手机怎么打开")!;
  expect(first.cells).toEqual(["5", "16", "—", "1", "0", "0", "搜一搜 88%"]);
  expect(stats.rows.find((row) => row.title === "怎么把网页放到手机桌面")!.cells[0]).toBe("—");
});

test("写稿会话卡住超过 3 小时要提醒", () => {
  const view = pocketView([{ id: "009", keyword: "卡住的", title: "", status: "writing", startedAt: "2026-12-11T01:00:00Z" }], "", NOW);
  expect(view.attention).toEqual(["「卡住的」从 09:00 写到现在还没写完，写稿会话可能卡住了"]);
});

test("搬小书：存好没发的草稿要提醒你去发；已发带公众号和微博两个链接；没有阅读数据", () => {
  const queue = [
    { id: "003", keyword: "小红书账号迁移", articleTitle: "小红书账号迁移怎么弄", status: "published", url: "https://mp/3", publishedAt: "2026-12-11T01:06:01Z", weiboUrl: "https://weibo/1", weiboAt: "2026-12-11T01:07:32Z" },
    { id: "004", keyword: "关注怎么转移", articleTitle: "小红书关注怎么转移", status: "drafted", draftedAt: "2026-12-10T12:10:00Z" },
    { id: "005", keyword: "换号", status: "todo" },
  ];
  const replies = { seen: {
    a: { at: "2026-12-11T04:31:17Z", action: "pass" }, b: { at: "2026-12-11T04:31:18Z", action: "reply", url: "https://weibo/r" }, c: { at: "2026-12-10T04:00:00Z", action: "pass" },
  } };
  const view = bxsView(queue, replies, [{ day: "2026-12-11", candidates: 3 }, { day: "2026-12-10", candidates: 2 }], NOW);
  expect(view.attention).toEqual(["草稿「小红书关注怎么转移」存好了还没发：在手机「订阅号助手」里发"]);
  expect(view.published[0]).toMatchObject({ title: "小红书账号迁移怎么弄", url: "https://mp/3", links: [{ label: "微博", url: "https://weibo/1" }] });
  expect(view.today.map((entry) => entry.title)).toEqual(["小红书账号迁移怎么弄", "微博：小红书账号迁移怎么弄"]);
  expect(view.plan.map((entry) => entry.title)).toEqual(["小红书关注怎么转移", "换号"]);
  expect(view.stats).toBeNull();
  expect(view.replies).toEqual([
    { day: "2026-12-11", candidates: 3, sent: 1, passed: 1 },
    { day: "2026-12-10", candidates: 2, sent: 0, passed: 1 },
  ]);
});

test("微博回复候选数：数「## 第 N 条」", () => {
  expect(countReplyCandidates("---\ntitle: x\n---\n今天挑了 3 条\n\n## 第 1 条：a\n- x\n## 第 2 条：b\n## 第 3 条：c\n")).toBe(3);
  expect(countReplyCandidates("今天没挑")).toBe(0);
});

test("补发快手：全占说发过、快手还没发的按最早发出排；快手发成的算已补，只失败过的照样待补，失败原因列出来", () => {
  const pub = (accountId: string, nickname: string, status: string, at: string, extra: Record<string, unknown> = {}) =>
    ({ platform: accountId.split(":")[0], accountId, nickname, status, title: "t", url: null, error: null, createdAt: at, publishedAt: status === "published" ? at : null, ...extra });
  const projects = [
    { name: "p-new", publications: [pub("douyin:1", "全占说", "published", "2026-12-05T00:00:00Z", { title: "新的" })] },
    { name: "p-old", publications: [pub("channels:2", "全占说", "published", "2026-11-01T00:00:00Z", { title: "旧的" })] },
    { name: "p-done", publications: [
      pub("channels:2", "全占说", "published", "2026-11-02T00:00:00Z"),
      pub("kuaishou:3369432401", "全占说", "published", "2026-12-11T05:10:00Z", { title: "补好的", url: "https://kuaishou/1" }),
    ] },
    { name: "p-failed", publications: [
      pub("channels:2", "全占说", "published", "2026-11-03T00:00:00Z", { title: "失败过的" }),
      pub("kuaishou:3369432401", "全占说", "failed", "2026-12-11T05:20:00Z", { title: "失败过的", error: "上传失败" }),
    ] },
    { name: "p-other", publications: [pub("douyin:9", "别的号", "published", "2026-11-01T00:00:00Z")] },
  ];
  const view = backfillView(projects, NOW);
  expect(view.plan.map((entry) => entry.title)).toEqual(["旧的", "失败过的", "新的"]);
  expect(view.planNote).toBe("还剩 3 条没补，按每天 5 条，1 天补完");
  expect(view.published).toEqual([expect.objectContaining({ title: "补好的", url: "https://kuaishou/1" })]);
  expect(view.today.map((entry) => entry.title)).toEqual(["补好的"]);
  expect(view.failed).toEqual([expect.objectContaining({ title: "失败过的", note: "上传失败" })]);
});

test("CronBox 服务返回的 script_path 是相对 base_dir 的，也要认得出", () => {
  const pocket = ROUTINES.find((r) => r.id === "pocket-wx")!;
  const relative = schedule("p1", "/u/pocket-wx/marketing/wechat/scripts/publish.sh", "0 8 * * *", { script_path: "publish.sh" });
  const view = stepStates(pocket, [relative], [job("j1", "p1", "success", "2026-12-11T00:00:00Z")], NOW);
  expect(view.steps.find((step) => step.label === "发表")).toMatchObject({ missing: false, lastRun: { status: "success" } });
});

test("CronBox 把失败记成 failure：照样算最近一次失败", () => {
  const bxs = ROUTINES.find((r) => r.id === "bxs-wx")!;
  const s = schedule("b1", "/u/video/operations/bxs-wx/scripts/remind.sh", "0 9 * * *", { script_path: "remind.sh" });
  const view = stepStates(bxs, [s], [job("j1", "b1", "failure", "2026-12-11T01:00:00Z", { error: null, logs: "发了微博\n连不上薯薯（8792）" })], NOW);
  expect(view.attention).toEqual(["「提醒发草稿、发微博」最近一次失败：连不上薯薯（8792）"]);
});
