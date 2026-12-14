/// 运营里的「日常任务」主题：每天定时跑的运营脚本（公众号、微博、补发快手），按主题看主要任务、执行记录、计划、数据。
/// 这里是纯逻辑：主题定义、CronBox 的计划 / 运行记录怎么对到每一步、各项目自己的队列和统计文件怎么读成页面要的样子。
/// 读文件、调 CronBox / amux 在主进程（main/routines.ts）；这里不碰文件和网络，bun 测试直接引入。设计见
/// docs/superpowers/specs/2026-12-11-ops-routine-topics-design.md
import { describeCron, type CronJob, type CronSchedule } from "./cron";

export type RoutineId = "pocket-wx" | "bxs-wx" | "kuaishou-backfill";

export interface RoutineStepDef {
  /** 脚本路径的结尾，用来在 CronBox 的计划里认出它 */
  script: string;
  label: string;
  /** 同一个脚本有几个计划时，靠参数分（比如补发到快手 / 小红书） */
  args?: Record<string, unknown>;
}

export interface RoutineDef {
  id: RoutineId;
  name: string;
  /** 一句话：这个主题每天干什么 */
  task: string;
  steps: RoutineStepDef[];
}

export const ROUTINES: RoutineDef[] = [
  {
    id: "pocket-wx",
    name: "全占科技公众号",
    task: "每晚写一篇存草稿（在 Peek 里预览），早上 8 点发一篇；发出后 2 小时、24 小时、72 小时各记一次数据",
    steps: [
      { script: "pocket-wx/marketing/wechat/scripts/nightly.sh", label: "写稿存草稿" },
      { script: "pocket-wx/marketing/wechat/scripts/publish.sh", label: "发表" },
      { script: "pocket-wx/marketing/wechat/scripts/stats.sh", label: "记数据" },
    ],
  },
  {
    id: "bxs-wx",
    name: "搬小书",
    task: "每晚写一篇公众号草稿（你在手机上发）；早上提醒发草稿、把配套内容发微博「搬小书APP」；中午挑微博回复候选（你点了才发）",
    steps: [
      { script: "video/operations/bxs-wx/scripts/nightly.sh", label: "写稿存草稿" },
      { script: "video/operations/bxs-wx/scripts/remind.sh", label: "提醒发草稿、发微博" },
      { script: "video/operations/bxs-wx/scripts/weibo-reply.sh", label: "挑微博回复" },
    ],
  },
  {
    id: "kuaishou-backfill",
    name: "全占说补发快手",
    task: "每天 13:00 把全占说已经发到抖音 / 视频号、还没发到快手的视频补发 5 条（最早的先补）",
    steps: [
      { script: "opc/hub/scripts/xhs-backfill.mjs", label: "补发 5 条到快手", args: { to: "kuaishou" } },
    ],
  },
];

// —— 页面要的形状 ——

export interface RoutineRun {
  id: string;
  label: string;
  status: string;
  startedAt: string | null;
  durationMs: number | null;
  error: string | null;
  /** CronBox 抓的输出，截到最后 4000 字 */
  logs: string;
}

export interface RoutineStepState {
  label: string;
  /** CronBox 里没找到这个计划 */
  missing: boolean;
  cron: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRun: RoutineRun | null;
}

export interface RoutineEntry {
  title: string;
  url: string | null;
  at: string | null;
  /** 补充说明：状态、失败原因 */
  note?: string;
  links?: { label: string; url: string }[];
}

export interface RoutinePlanEntry {
  title: string;
  /** 本地日期 YYYY-MM-DD；排不出日期的是 null */
  date: string | null;
  status: string;
}

export interface RoutineStats {
  columns: string[];
  rows: { title: string; url: string | null; cells: string[] }[];
}

export interface RoutineReplyDay {
  day: string;
  candidates: number;
  sent: number;
  passed: number;
}

export interface RoutineContent {
  today: RoutineEntry[];
  plan: RoutinePlanEntry[];
  planNote?: string;
  published: RoutineEntry[];
  failed?: RoutineEntry[];
  stats: RoutineStats | null;
  statsNote?: string;
  replies?: RoutineReplyDay[];
  attention: string[];
}

export interface RoutineDetail extends RoutineContent {
  id: RoutineId;
  name: string;
  task: string;
  steps: RoutineStepState[];
  runs: RoutineRun[];
  /** 读不了的数据（文件不在、格式不对、服务连不上），页面上照实说 */
  problems: string[];
}

// —— 工具 ——

const pad = (n: number) => String(n).padStart(2, "0");
/** 本地日期 YYYY-MM-DD */
export const localDay = (value: string | number | Date) => {
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split("-").map(Number);
  return localDay(new Date(y, m - 1, d + n));
};
const clock = (value: string) => {
  const d = new Date(value);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const asList = (value: unknown): Record<string, any>[] =>
  (Array.isArray(value) ? value : []).filter((item): item is Record<string, any> => Boolean(item) && typeof item === "object");
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const STUCK_MS = 3 * 3600_000;

function parseArgs(json: string): Record<string, unknown> {
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** CronBox 服务给的 script_path 是相对 base_dir 的（命令行显示的是绝对路径），两种都接 */
export const scriptOf = (schedule: CronSchedule) =>
  schedule.script_path.startsWith("/") ? schedule.script_path : `${schedule.base_dir}/${schedule.script_path}`;

const matches = (step: RoutineStepDef, schedule: CronSchedule) =>
  scriptOf(schedule).endsWith(step.script) &&
  Object.entries(step.args ?? {}).every(([key, value]) => parseArgs(schedule.args)[key] === value);

// —— 执行记录 ——

/** CronBox 记成 failure（老版本 failed） */
export const isFailed = (status: string) => status === "failure" || status === "failed";

/** 每一步对上 CronBox 的计划，带上最近一次运行；所有运行新的在前；最近一次失败的进「需要你处理」 */
export function stepStates(def: RoutineDef, schedules: CronSchedule[], jobs: CronJob[], now: Date) {
  const runs: RoutineRun[] = [];
  const attention: string[] = [];
  const steps = def.steps.map((step): RoutineStepState => {
    const schedule = schedules.find((s) => matches(step, s));
    if (!schedule) return { label: step.label, missing: true, cron: "", enabled: false, nextRunAt: null, lastRun: null };
    const mine = jobs
      .filter((job) => job.schedule_id === schedule.id)
      .map((job): RoutineRun => ({
        id: job.id, label: step.label, status: job.status, startedAt: job.started_at ?? job.created_at,
        durationMs: job.duration_ms, error: job.error, logs: job.logs.slice(-4000),
      }))
      .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
    runs.push(...mine);
    const lastRun = mine[0] ?? null;
    if (schedule.enabled && lastRun && isFailed(lastRun.status)) {
      attention.push(`「${step.label}」最近一次失败：${lastRun.error || lastRun.logs.trim().split("\n").pop() || "没有输出"}`);
    }
    return {
      label: step.label, missing: false, cron: describeCron(schedule.cron_expr), enabled: schedule.enabled,
      nextRunAt: schedule.enabled ? schedule.next_run_at : null, lastRun,
    };
  });
  void now;
  runs.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
  return { steps, runs, attention };
}

// —— 全占科技公众号 ——

function stuck(item: Record<string, any>, now: Date): string | null {
  const started = str(item.startedAt);
  if (item.status !== "writing" || !started || now.getTime() - Date.parse(started) < STUCK_MS) return null;
  return `「${item.keyword}」从 ${clock(started)} 写到现在还没写完，写稿会话可能卡住了`;
}

/** 待写的一天一篇往后排：起点是今天还是明天，由调用方按「今天还会不会再出一篇」定 */
function datedPlan(items: Record<string, any>[], start: string, label: (item: Record<string, any>) => string): RoutinePlanEntry[] {
  return items.map((item, index) => ({ title: label(item), date: addDays(start, index), status: String(item.status) }));
}

const SOURCE_SHARE = (sources: Record<string, number>) => {
  const total = Object.values(sources).reduce((sum, n) => sum + n, 0);
  const top = Object.entries(sources).sort((a, b) => b[1] - a[1])[0];
  return top && total > 0 ? `${top[0]} ${Math.round((top[1] / total) * 100)}%` : "—";
};

export function pocketView(queueInput: unknown, statsText: string, now: Date): RoutineContent {
  const queue = asList(queueInput);
  const today = localDay(now);
  const published = queue
    .filter((item) => item.status === "published")
    .map((item): RoutineEntry => ({ title: str(item.title) ?? item.keyword, url: str(item.url), at: str(item.publishedAt) }))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const pending = [
    ...queue.filter((item) => item.status === "drafted"),
    ...queue.filter((item) => item.status === "writing"),
    ...queue.filter((item) => item.status === "todo"),
  ];
  // 早上 8 点发一篇：今天已经发过或过了 8 点，下一篇就是明天
  const publishedToday = published.some((entry) => entry.at && localDay(entry.at) === today);
  const start = publishedToday || now.getHours() >= 8 ? addDays(today, 1) : today;
  const attention: string[] = [];
  for (const item of queue) {
    if (item.status === "drafted" && !item.previewedAt) attention.push(`草稿「${item.keyword}」还没在 Peek 里预览过，早上 8 点发不出去`);
    const late = stuck(item, now);
    if (late) attention.push(late);
  }

  // stats.jsonl：每篇每个时间点一行；同一篇同一个时间点以最后一行为准
  const lines = statsText.split("\n").flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return row && typeof row === "object" ? [row as Record<string, any>] : [];
    } catch {
      return [];
    }
  }).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const rows = queue.filter((item) => item.status === "published").map((item) => {
    const mine = lines.filter((row) => row.id === item.id);
    const read = (window: string) => {
      const row = mine.filter((r) => r.window === window).pop();
      return row ? String(row.read ?? 0) : "—";
    };
    const latest = mine[mine.length - 1];
    const num = (key: string) => (latest ? String(latest[key] ?? 0) : "—");
    return {
      title: str(item.title) ?? item.keyword, url: str(item.url), at: str(item.publishedAt) ?? "",
      cells: [read("2h"), read("24h"), read("72h"), num("share"), num("collect"), num("follow"), latest ? SOURCE_SHARE(latest.sources ?? {}) : "—"],
    };
  }).sort((a, b) => b.at.localeCompare(a.at)).map(({ at: _at, ...row }) => row);

  return {
    today: published.filter((entry) => entry.at && localDay(entry.at) === today),
    plan: datedPlan(pending, start, (item) => str(item.title) ?? item.keyword),
    published,
    stats: { columns: ["2h 阅读", "24h 阅读", "72h 阅读", "分享", "收藏", "关注", "主要来源"], rows },
    attention,
  };
}

// —— 搬小书 ——

export function countReplyCandidates(markdown: string): number {
  return (markdown.match(/^## 第 \d+ 条/gm) ?? []).length;
}

export function bxsView(queueInput: unknown, repliesInput: unknown, replyFiles: { day: string; candidates: number }[], now: Date): RoutineContent {
  const queue = asList(queueInput);
  const today = localDay(now);
  const title = (item: Record<string, any>) => str(item.articleTitle) ?? str(item.title) ?? item.keyword;
  const published = queue
    .filter((item) => item.status === "published")
    .map((item): RoutineEntry => ({
      title: title(item), url: str(item.url), at: str(item.publishedAt),
      links: str(item.weiboUrl) ? [{ label: "微博", url: item.weiboUrl }] : [],
    }))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const todays: RoutineEntry[] = [];
  for (const item of queue) {
    if (item.status === "published" && str(item.publishedAt) && localDay(item.publishedAt) === today) {
      todays.push({ title: title(item), url: str(item.url), at: item.publishedAt });
    }
    if (str(item.weiboAt) && localDay(item.weiboAt) === today) todays.push({ title: `微博：${title(item)}`, url: str(item.weiboUrl), at: item.weiboAt });
    if (item.status === "drafted" && str(item.draftedAt) && localDay(item.draftedAt) === today) todays.push({ title: `草稿：${title(item)}`, url: null, at: item.draftedAt });
  }
  todays.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));

  const attention: string[] = [];
  for (const item of queue) {
    if (item.status === "drafted") attention.push(`草稿「${title(item)}」存好了还没发：在手机「订阅号助手」里发`);
    const late = stuck(item, now);
    if (late) attention.push(late);
  }

  // 草稿每晚写一篇：今晚已经写了（或有没发的草稿挡着）就从明天排
  const pending = [
    ...queue.filter((item) => item.status === "drafted"),
    ...queue.filter((item) => item.status === "writing"),
    ...queue.filter((item) => item.status === "todo"),
  ];
  const draftedTonight = queue.some((item) => str(item.draftedAt) && localDay(item.draftedAt) === today && now.getHours() >= 20);
  const blocked = queue.some((item) => item.status === "drafted" || item.status === "writing");
  const plan = pending.map((item, index): RoutinePlanEntry => ({
    title: title(item),
    date: item.status === "drafted" || item.status === "writing"
      ? null
      : addDays(blocked || draftedTonight ? addDays(today, 1) : today, index - pending.filter((p) => p.status !== "todo").length),
    status: String(item.status),
  }));

  const seen = repliesInput && typeof repliesInput === "object" ? (repliesInput as { seen?: Record<string, any> }).seen ?? {} : {};
  const decided = Object.values(seen).filter((value) => value && typeof value === "object" && str(value.at));
  const days = new Set([...replyFiles.map((file) => file.day), ...decided.map((value) => localDay(value.at))]);
  const replies = [...days].sort().reverse().map((day) => ({
    day,
    candidates: replyFiles.find((file) => file.day === day)?.candidates ?? 0,
    sent: decided.filter((value) => localDay(value.at) === day && value.action === "reply").length,
    passed: decided.filter((value) => localDay(value.at) === day && value.action === "pass").length,
  }));

  return { today: todays, plan, published, stats: null, statsNote: "搬小书没有记录阅读数据", replies, attention };
}

// —— 全占说补发快手 ——

const KUAISHOU = "kuaishou:3369432401";
const SOURCE = "全占说";
const PER_DAY = 5;

/** 和 xhs-backfill.mjs 的挑法一样：全占说发出去过、快手上没有「发了 / 在发 / 可能发了」的，最早发出的先补 */
export function backfillView(projects: { name: string; publications: unknown }[], now: Date): RoutineContent & { failed: RoutineEntry[] } {
  const today = localDay(now);
  const todo: { title: string; first: string }[] = [];
  const published: RoutineEntry[] = [];
  const failed: RoutineEntry[] = [];
  for (const project of projects) {
    const pubs = asList(project.publications);
    const sent = pubs.filter((p) => p.status === "published" && p.nickname === SOURCE && p.accountId !== KUAISHOU);
    if (sent.length === 0) continue;
    const mine = pubs.filter((p) => p.accountId === KUAISHOU);
    const done = mine.find((p) => p.status === "published");
    if (done) {
      published.push({ title: str(done.title) ?? project.name, url: str(done.url), at: str(done.publishedAt) ?? str(done.createdAt) });
      continue;
    }
    if (mine.some((p) => p.status !== "failed" && p.status !== "draftfailed")) continue; // 在发 / 结果不明，不算待补
    const first = sent.map((p) => str(p.publishedAt) ?? str(p.createdAt) ?? "").sort()[0];
    todo.push({ title: str(sent[0].title) ?? project.name, first });
    const lastFail = mine.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if (lastFail) failed.push({ title: str(lastFail.title) ?? project.name, url: null, at: str(lastFail.createdAt), note: str(lastFail.error) ?? "没发成" });
  }
  todo.sort((a, b) => a.first.localeCompare(b.first));
  published.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  failed.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  // 13:00 跑：过了点今天这 5 条已经补过了，从明天排
  const start = now.getHours() >= 13 ? addDays(today, 1) : today;
  return {
    today: published.filter((entry) => entry.at && localDay(entry.at) === today),
    plan: todo.map((item, index) => ({ title: item.title, date: addDays(start, Math.floor(index / PER_DAY)), status: "todo" })),
    planNote: `还剩 ${todo.length} 条没补，按每天 ${PER_DAY} 条，${Math.ceil(todo.length / PER_DAY)} 天补完`,
    published,
    failed,
    stats: null,
    statsNote: "补发进度见「已补发」和「失败的」；快手上的播放数据还没接",
    attention: [],
  };
}
