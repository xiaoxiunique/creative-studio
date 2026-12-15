import { isPlatformId, platformInfo } from "@shared/types";
/**
 * 创作模式的纯规则，照手机 App 搬过来：聊天时间线（ChatLayout.swift）、显示文字
 * （CreationFormat.swift）、发布平台和发布意图（CreationModels.swift、PublishCards.swift）、
 * 附件（CreationComposer.swift）。不碰 DOM 和 React，bun 测试里可直接引入。
 */
import type { CreationProject, CreationPublication, CreationQuote, CreationRun, CreationSegment, CreationVersion, OpsDayRef, PublicationStatus } from "./types";

// MARK: 时间

/** ISO 时间，带不带毫秒都认；认不出给 null */
function parseIso(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

/** 某一刻在某时区（不传就是本机）的年月日时分秒 */
function zoned(date: Date, timeZone?: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** 时区里的墙上时间 → 那一刻；夏令时切换处按换算后的偏移再校一次 */
function fromZoned(p: ZonedParts, timeZone?: string): Date {
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetAt = (t: number) => {
    const z = zoned(new Date(t), timeZone);
    return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second) - t;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t);
}

// MARK: 聊天时间线（ChatLayout.swift）

/** 项目聊天里的一行；`id` 和手机 App 一样 */
export type ChatRow =
  | { kind: "system"; id: string; text: string }
  /** `collapsed`：同一项目第二次起的 create，带的还是那份说明，只露第一行 */
  | { kind: "mine"; id: string; run: CreationRun; collapsed?: boolean }
  | { kind: "ack"; id: string; run: CreationRun }
  | { kind: "card"; id: string; run: CreationRun }
  | { kind: "superseded"; id: string; run: CreationRun }
  /** 用户对这单发布说的话（`entries[index]`） */
  | { kind: "pubRequest"; id: string; publication: CreationPublication; index: number }
  /** 被后来一版替掉的文案，置灰 */
  | { kind: "pubOld"; id: string; publication: CreationPublication; index: number }
  /** 这单发布现在的卡片：文案、进度或结果 */
  | { kind: "pubLive"; id: string; publication: CreationPublication };

export const PAGE_SIZE = 50;

const byTime = <T>(at: (x: T) => string) => (a: T, b: T) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0);

/** 各轮和各单发布排成一条时间线；一轮的几行挨在一起，发布的每一句各按时间落位 */
export function chatRows(runs: CreationRun[], publications: CreationPublication[] = []): ChatRow[] {
  const chunks: { at: string; rows: ChatRow[] }[] = [];
  let created = false;
  runs.forEach((run, i) => {
    // 电脑上做的版本没有用户的话
    const rows: ChatRow[] = [];
    if (run.systemNotice) {
      rows.push({ kind: "system", id: `system-${run.id}`, text: run.systemNotice });
    } else if (run.text || run.quotes.length) {
      rows.push({ kind: "mine", id: `mine-${run.id}`, run, ...(run.kind === "create" && created ? { collapsed: true } : {}) });
    }
    if (run.kind === "create") created = true;
    // bp 偶尔把英文原话当复述交回来（"Waiting for the scheduled check."），不显示
    if (stageText(run.ack, "") !== "") rows.push({ kind: "ack", id: `ack-${run.id}`, run });
    // 没做成的那一轮，后来有一轮做成了（或回了话），就不再挂着「⚠ 没做完 · 重试」
    const recovered = (run.status === "failed" || run.status === "interrupted")
      && runs.slice(i + 1).some((r) => r.status === "done" || r.status === "replied");
    if (run.status === "superseded") rows.push({ kind: "superseded", id: `superseded-${run.id}`, run });
    else if (!recovered) rows.push({ kind: "card", id: `card-${run.id}`, run });
    chunks.push({ at: run.startedAt, rows });
  });
  for (const p of publications) {
    const turns = p.entries ?? [];
    // 最后一句是文案时它就是活的卡片；之后又提了修改，它就成了历史
    const live = turns.length > 0 && turns[turns.length - 1].kind === "draft" ? turns.length - 1 : -1;
    turns.forEach((turn, i) => {
      if (i === live) return;
      const row: ChatRow = turn.kind === "draft"
        ? { kind: "pubOld", id: `pub-old-${p.id}-${i}`, publication: p, index: i }
        : { kind: "pubRequest", id: `pub-request-${p.id}-${i}`, publication: p, index: i };
      chunks.push({ at: turn.at, rows: [row] });
    });
    chunks.push({ at: turns.length > 0 ? turns[turns.length - 1].at : p.createdAt, rows: [{ kind: "pubLive", id: `pub-live-${p.id}`, publication: p }] });
  }
  // sort 是稳定的，同一时间按加入顺序
  return chunks.sort(byTime((c) => c.at)).flatMap((c) => c.rows);
}

/**
 * 不是 App 里哪一轮做出来的版本（电脑上的 agent 做的），当成做完的轮次，显示得和别的结果一样。
 * manifest 的 `created` 是 Mac 本地时间 "yyyy-MM-dd HH:mm:ss"；轮次用 UTC ISO。
 */
export function builtElsewhere(versions: CreationVersion[], runs: CreationRun[], timeZone?: string): CreationRun[] {
  const made = new Set(runs.map((r) => r.version).filter((v): v is string => v != null));
  return versions.filter((v) => !made.has(v.version)).map((v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v.created);
    const at = m
      ? fromZoned({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: +m[6] }, timeZone).toISOString()
      : v.created;
    return {
      id: `built-${v.version}`, kind: "feedback", text: "", quotes: [], mergedFrom: [], status: "done", ack: "",
      stage: null, progress: 1, etaSeconds: null, changes: v.note === "" ? [] : [v.note], reply: "",
      version: v.version, durationDelta: null, error: null, retryable: false, startedAt: at, endedAt: at,
    };
  });
}

/** App 的轮次和电脑上做的版本，旧的在前 */
export function mergedRuns(runs: CreationRun[], built: CreationRun[]): CreationRun[] {
  if (built.length === 0) return runs;
  return [...runs, ...built].sort(byTime((r) => r.startedAt));
}

/** 还给「继续改」的结果卡：只有最新那张 */
export function latestResultId(runs: CreationRun[]): string | null {
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i].status === "done") return runs[i].id;
  return null;
}

/** 最新的 `limit` 轮；更早的往上翻再加载 */
export function visibleRuns(runs: CreationRun[], limit: number): CreationRun[] {
  return limit <= 0 ? [] : runs.slice(-limit);
}

// MARK: 显示文字（CreationFormat.swift）

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 「其他」tab 的 id：没有标签的项目 */
export const OTHER_TAB = "\u0000other";

/** 项目列表顶上的 tab：全部、每个标签（项目多的在前）、没标签的「其他」；一个标签都没有就不分 */
export function projectTabs(projects: Pick<CreationProject, "tags">[]): { id: string; label: string; count: number }[] {
  const counts = new Map<string, number>();
  let untagged = 0;
  for (const p of projects) {
    if (!p.tags?.length) untagged++;
    for (const t of p.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const tags = [...counts].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, label: id, count }));
  return [{ id: "", label: "全部", count: projects.length }, ...tags, ...(untagged ? [{ id: OTHER_TAB, label: "其他", count: untagged }] : [])];
}

export function inTab(p: Pick<CreationProject, "tags">, tab: string): boolean {
  if (!tab) return true;
  if (tab === OTHER_TAB) return !p.tags?.length;
  return !!p.tags?.includes(tab);
}

/** 项目列表的分组：今天 / 昨天 / 更早（所在时区的日历日；没有时间的算更早） */
export function dayGroup(iso: string, now: Date = new Date(), timeZone?: string): "今天" | "昨天" | "更早" {
  const date = parseIso(iso);
  if (!date || date.getTime() <= 0) return "更早";
  const dayOf = (p: ZonedParts) => Date.UTC(p.year, p.month - 1, p.day);
  const days = Math.round((dayOf(zoned(now, timeZone)) - dayOf(zoned(date, timeZone))) / 86_400_000);
  return days <= 0 ? "今天" : days === 1 ? "昨天" : "更早";
}

/** 刚刚 / 10:42 / 昨天 / 周一 / 10/20 / 2025/10/20 */
export function relativeTime(iso: string, now: Date = new Date(), timeZone?: string): string {
  const date = parseIso(iso);
  // amux 给从没动过的项目发 1970-01-01（零时刻），当作没有时间
  if (!date || date.getTime() <= 0) return "";
  if (now.getTime() - date.getTime() < 60_000) return "刚刚";
  const d = zoned(date, timeZone);
  const n = zoned(now, timeZone);
  const dayOf = (p: ZonedParts) => Date.UTC(p.year, p.month - 1, p.day);
  const days = Math.round((dayOf(n) - dayOf(d)) / 86_400_000);
  if (days === 0) return `${String(d.hour).padStart(2, "0")}:${String(d.minute).padStart(2, "0")}`;
  if (days === 1) return "昨天";
  if (days < 7) return WEEKDAYS[new Date(dayOf(d)).getUTCDay()];
  if (d.year === n.year) return `${d.month}/${d.day}`;
  return `${d.year}/${d.month}/${d.day}`;
}

export function versionNumber(version: string): number | null {
  return /^v[+-]?\d+$/.test(version) ? parseInt(version.slice(1), 10) : null;
}

/**
 * 定稿是哪一版：运营的条目只看运营确认的那一版（项目自己的定稿可能停在旧版），
 * 别的项目是标了 final 的那一版或项目的 finalVersion。`stale`：定稿不是最新一版（versions 新的在前）
 */
export function finalState(
  project: { finalVersion: string | null }, versions: CreationVersion[], opsDay: OpsDayRef | null,
): { version: string | null; stale: boolean } {
  // 运营的条目只认运营确认的那一版：没确认（或在重做）就是没有定稿，不拿项目自己的旧定稿冒充
  const confirmed = opsDay?.confirmedVersion;
  const version = opsDay
    ? (typeof confirmed === "string" && confirmed !== "" ? confirmed : null)
    : versions.find((v) => v.final)?.version ?? project.finalVersion;
  return { version, stale: version != null && versions.length > 0 && versions[0].version !== version };
}

export function versionTitle(version: string): string {
  const n = versionNumber(version);
  return n == null ? version : `第 ${n} 版`;
}

/** 服务端只列有清单的版本（新的在前）。编号有空档不代表文件一定被删除了。 */
export function versionGapHint(versions: Pick<CreationVersion, 'version'>[]): string {
  let last = 0;
  let firstGap = 0;
  for (let i = versions.length - 1; i >= 0; i--) {
    const n = versionNumber(versions[i].version);
    if (n == null || !Number.isSafeInteger(n) || n <= last) return '';
    if (n > last + 1 && !firstGap) firstGap = last + 1;
    last = n;
  }
  if (!firstGap) return '';
  const missing = last - versions.length;
  return missing === 1 ? `第 ${firstGap} 版暂不可用` : `有 ${missing} 个版本暂不可用`;
}

/** 时长按钟表写：`12:14`，满一小时 `1:02:05`；没有就空 */
export function seconds(value: number | null | undefined): string {
  if (value == null || value <= 0) return "";
  const t = Math.round(value);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** "短了 1.8 秒" / "长了 2.0 秒"；不到 0.05 秒不说 */
export function deltaText(delta: number | null | undefined): string | null {
  if (delta == null || Math.abs(delta) < 0.05) return null;
  return `${delta < 0 ? "短了" : "长了"} ${Math.abs(delta).toFixed(1)} 秒`;
}

/** 进度卡的倒计时："约 45 秒" / "约 3 分钟" / "快好了" */
export function etaText(etaSeconds: number | null | undefined, startedAt: Date, now: Date = new Date()): string {
  if (etaSeconds == null) return "";
  const left = etaSeconds - (now.getTime() - startedAt.getTime()) / 1000;
  if (left <= 0) return "快好了";
  if (left < 60) return `约 ${Math.round(left)} 秒`;
  return `约 ${Math.max(1, Math.round(left / 60))} 分钟`;
}

/** 从确认到已发布用了多久："耗时 47 秒" / "耗时 7 分 44 秒" */
export function took(start: string | null | undefined, end: string | null | undefined): string | null {
  const s = start ? parseIso(start) : null;
  const e = end ? parseIso(end) : null;
  if (!s || !e || e < s) return null;
  const total = Math.round((e.getTime() - s.getTime()) / 1000);
  const m = Math.floor(total / 60);
  const sec = total % 60;
  if (m === 0) return `耗时 ${sec} 秒`;
  return sec === 0 ? `耗时 ${m} 分钟` : `耗时 ${m} 分 ${sec} 秒`;
}

// MARK: 发布平台（CreationModels.swift、PublishCards.swift）

/** 拍板的平台 id，按选账号时的顺序 */
export const PLATFORMS = ["xiaohongshu", "channels", "douyin", "bilibili", "youtube", "kuaishou", "toutiao", "weibo"];

// 兼容原创作规则的导出；界面平台徽标统一由 PlatformMark 绘制。
export function platformLabel(platform: string): string {
  return isPlatformId(platform) ? platformInfo(platform).label : platform || "小红书";
}

/** 角标上的字 */
export function platformBadge(platform: string): string {
  return isPlatformId(platform) && platform !== "xiaohongshu" ? platformInfo(platform).badge : "书";
}

export function titleName(platform: string): string {
  return platform === "channels" ? "短标题" : "标题";
}

/** 标题字数范围（含两端） */
export function titleRange(platform: string): { min: number; max: number } {
  if (platform === "channels") return { min: 6, max: 16 };
  if (platform === "douyin") return { min: 1, max: 30 };
  if (platform === "bilibili") return { min: 1, max: 80 };
  if (platform === "youtube") return { min: 1, max: 100 };
  // 快手、微博是整段文字的第一行；头条视频只有标题
  if (platform === "kuaishou" || platform === "toutiao" || platform === "weibo") return { min: 1, max: 30 };
  return { min: 1, max: 20 };
}

/**
 * 发出去谁看得见：现在每条都公开发，服务端在 `audience` 里说；以前的记录没有这个字段，
 * 那时视频号公开、抖音 / 小红书 / B 站除非运营计划发都是仅自己可见
 */
export function audience(p: Pick<CreationPublication, "platform" | "public" | "audience">): string {
  if (p.audience) return p.audience === "public" ? "公开" : "仅自己可见";
  return p.platform === "channels" || p.public === true ? "公开" : "仅自己可见";
}

/** 旧创作规则的兼容值，仅供旧调用方；界面统一使用 PlatformMark。 */
export function platformColor(platform: string): string {
  if (platform === "channels") return "#fa9921";
  if (platform === "douyin") return "#008c99";
  return platformInfo(isPlatformId(platform) ? platform : "xiaohongshu").color;
}

// MARK: 发布的草稿和状态（hub 的 check_draft_for、PublishCards.swift、PublicationList.swift）

/** 字符数（emoji 等算一个，和 Rust 的 chars().count() 一样） */
const charCount = (s: string) => [...s].length;

/** 去掉首尾空白后的标题字数，草稿卡上实时显示 */
export function titleCount(title: string): number {
  return charCount(title.trim());
}

/** B 站标签的上限（同 hub 的 publish.rs、bilibili_publish） */
export const TAG_MAX = 10;
export const TAG_CHARS_MAX = 20;

/**
 * 输入框里的标签：去掉 #、空的和重复的（同 hub 的整理）。B 站空格、逗号、顿号都分开；
 * YouTube 的标签里可以有空格，只按逗号、顿号、换行分
 */
export function parseTags(text: string, platform = "bilibili"): string[] {
  const out: string[] = [];
  for (const raw of text.split(platform === "youtube" ? /[,，、\n]+/ : /[\s,，、]+/)) {
    const tag = raw.replace(/^#+/, "").trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** YouTube 算标签总长的办法：每个标签的字数，含空格的 +2（会加引号），标签之间一个逗号 */
export function youtubeTagsLength(tags: string[]): number {
  return tags.reduce((n, t) => n + charCount(t) + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1);
}

/** 草稿发不出去的原因（和服务端确认时的检查一致）；没问题给 null。`tags` 只有 B 站和 YouTube 看 */
export function draftProblem(platform: string, title: string, desc: string, tags: string[] = []): string | null {
  const { min, max } = titleRange(platform);
  const n = titleCount(title);
  if (n < min || n > max) return `${titleName(platform)}要 ${min}–${max} 个字`;
  if (platform === "youtube") {
    if (/[<>]/.test(title)) return "标题里不能有 < 或 >";
    if (/[<>]/.test(desc)) return "说明里不能有 < 或 >";
    if (charCount(desc) > 5000) return "说明太长了（最多 5000 字）";
    if (tags.some((t) => /[<>]/.test(t))) return "标签里不能有 < 或 >";
    if (youtubeTagsLength(tags) > 500) return "标签加起来太长了（最多 500 字）";
    return null;
  }
  if (platform === "bilibili") {
    if (charCount(desc) > 2000) return "简介太长了（最多 2000 字）";
    if (tags.length < 1 || tags.length > TAG_MAX) return `标签要 1–${TAG_MAX} 个`;
    const long = tags.find((t) => charCount(t) > TAG_CHARS_MAX);
    if (long) return `标签「${long}」超过 ${TAG_CHARS_MAX} 个字`;
    return null;
  }
  // 快手、微博发出去是一段文字：第一行标题，后面接正文（hub 的 post_text）
  if (platform === "kuaishou" || platform === "weibo") {
    const max = platform === "kuaishou" ? 500 : 2000;
    const whole = desc.trim() ? `${title.trim()}\n${desc.trim()}` : title.trim();
    return charCount(whole) > max ? `${platform === "kuaishou" ? "作品描述" : "微博"}太长了（最多 ${max} 字）` : null;
  }
  if (charCount(desc) > 1000) return "正文太长了（最多 1000 字）";
  return null;
}

export type PublishTone = "plain" | "ok" | "warn" | "bad";

const CARD_STATES: Record<PublicationStatus, { text: string; tone: PublishTone }> = {
  drafting: { text: "起草中", tone: "plain" },
  drafted: { text: "草稿", tone: "plain" },
  draftfailed: { text: "没写出文案", tone: "bad" },
  publishing: { text: "发布中", tone: "plain" },
  published: { text: "已发布", tone: "ok" },
  failed: { text: "没发成", tone: "bad" },
  unknown: { text: "结果不明", tone: "warn" },
};

/** 发布卡片标题右边的状态 */
export function publishStateLabel(p: Pick<CreationPublication, "status">): { text: string; tone: PublishTone } {
  return CARD_STATES[p.status] ?? { text: p.status, tone: "plain" };
}

const LIST_LABELS: Record<PublicationStatus, string> = {
  drafting: "起草中", drafted: "待确认", draftfailed: "没写出文案", publishing: "发布中",
  published: "已发布", failed: "没发成", unknown: "结果不明",
};

/** 发布记录里一单的状态 */
export function publicationLabel(status: PublicationStatus): string {
  return LIST_LABELS[status] ?? status;
}

/** 发布记录的一行："小红书 · 全占 · 已发布（仅自己可见） · 耗时 47 秒" */
export function publicationLine(p: CreationPublication): string {
  const head = `${platformLabel(p.platform)} · ${p.nickname} · ${publicationLabel(p.status)}`;
  if (p.status !== "published") return head;
  const t = took(p.publishStartedAt, p.publishedAt);
  return `${head}（${audience(p)}）` + (t ? ` · ${t}` : "");
}

/** 已发布卡片上的一行："🔒 仅自己可见 · 10:42 发布 · 耗时 47 秒" */
export function publishedNote(p: CreationPublication, timeZone?: string): string {
  const who = audience(p) === "公开" ? "🌐 公开" : "🔒 仅自己可见";
  const at = p.publishedAt ? parseIso(p.publishedAt) : null;
  if (!at) return who;
  const z = zoned(at, timeZone);
  const t = took(p.publishStartedAt, p.publishedAt);
  return `${who} · ${String(z.hour).padStart(2, "0")}:${String(z.minute).padStart(2, "0")} 发布` + (t ? ` · ${t}` : "");
}

/** 被替掉的第 index 句文案是第几稿 */
export function draftNumber(p: CreationPublication, index: number): number {
  return (p.entries ?? []).slice(0, index + 1).filter((e) => e.kind === "draft").length;
}

/** 选账号时某个平台一个账号都没有 */
export function noAccountsText(platform: string): string {
  return `拍板里还没有${platformLabel(platform)}账号`;
}

// MARK: 在对话里发布（CreationChatView.swift）

/** 「发布」要发的版本：最新的有视频的那一版（versions 新的在前） */
export function latestVideoVersion(versions: CreationVersion[]): string | null {
  return versions.find((v) => v.outputs.length > 0)?.version ?? null;
}

/** 草稿卡上的封面：名字以 cover 开头的图片，没有就第一张图 */
export function versionCover(v: CreationVersion | undefined): string | null {
  if (!v) return null;
  const cover = v.images.find((p) => p.slice(p.lastIndexOf("/") + 1).toLowerCase().startsWith("cover"));
  return cover ?? v.images[0] ?? null;
}

/** 详情还没到时先用项目列表的封面；看旧版时不能拿最新版的图占位。 */
export function stageCover(current: CreationVersion | undefined, latest: CreationProject['latest']): string | null {
  if (current && current.version !== latest?.version) return versionCover(current);
  return latest?.cover || versionCover(current);
}

/** 输入框里打字会去改的那单草稿（publications 新的在前）；`left` 是用户点 ✕ 不改了的那单 */
export function editingDraft(publications: CreationPublication[], left: string | null): CreationPublication | null {
  const p = publications.find((x) => x.public !== true && ["drafted", "draftfailed", "failed", "drafting"].includes(x.status));
  return p && p.id !== left ? p : null;
}

export type MessageRoute =
  | { kind: "redraft"; draft: CreationPublication }
  | { kind: "publish"; version: string; platform: string }
  | { kind: "send" };

/**
 * 发出的一句话往哪去：有草稿在改就是改文案；说了「发到抖音」且有带视频的版本就开始发布；
 * 其余照常发给 AI。带了图片 / 视频的消息总是照常发（手机上是带了引用）。
 */
export function routeMessage(text: string, hasMedia: boolean, draft: CreationPublication | null, latestVideo: string | null): MessageRoute {
  if (hasMedia) return { kind: "send" };
  if (draft) return { kind: "redraft", draft };
  const platform = publishIntent(text);
  if (platform && latestVideo) return { kind: "publish", version: latestVideo, platform };
  return { kind: "send" };
}

/** 往上翻页时，只排从最早显示的一轮之后的发布，免得旧发布堆在顶上 */
export function visiblePublications(runs: Pick<CreationRun, "startedAt">[], shown: Pick<CreationRun, "startedAt">[], publications: CreationPublication[]): CreationPublication[] {
  const first = shown[0]?.startedAt;
  if (runs.length <= shown.length || !first) return publications;
  return publications.filter((p) => {
    const turns = p.entries ?? [];
    return (turns.length > 0 ? turns[turns.length - 1].at : p.createdAt) >= first;
  });
}

// MARK: 发布意图（CreationModels.swift 的 PublishIntent）

const ASK = "(发|发布|投)(到|去|个)?\\s*";
const INTENTS: [RegExp, string][] = [
  [new RegExp(ASK + "视频号"), "channels"],
  [new RegExp(ASK + "抖音"), "douyin"],
  [new RegExp(ASK + "小红书"), "xiaohongshu"],
  [new RegExp(ASK + "(B\\s*站|b\\s*站|哔哩哔哩|bilibili)", "i"), "bilibili"],
  [new RegExp(ASK + "(youtube|油管)", "i"), "youtube"],
  [new RegExp(ASK + "快手"), "kuaishou"],
  [new RegExp(ASK + "(今日)?头条"), "toutiao"],
  [new RegExp(ASK + "微博"), "weibo"],
];

/** 「发到小红书」「发视频号」「投抖音」「投 B 站」这类话要发往的平台；不是要发布给 null */
export function publishIntent(text: string): string | null {
  for (const [re, platform] of INTENTS) if (re.test(text)) return platform;
  return null;
}

// MARK: 附件（CreationComposer.swift）

export interface SentFile { name: string; kind: "image" | "video" }

const UPLOADS = "/.cr/uploads/";

/** 发出去的消息里输入框追加的上传路径行，拆出来让聊天显示成图片 / 视频 */
export function splitAttachments(text: string): { text: string; files: SentFile[] } {
  const kept: string[] = [];
  const files: SentFile[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, "");
    const at = trimmed.indexOf(UPLOADS);
    if (trimmed.startsWith("/") && at >= 0) {
      const name = trimmed.slice(at + UPLOADS.length);
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
      if (name !== "" && !name.includes("/") && ["jpg", "png", "mov", "mp4", "m4v"].includes(ext)) {
        files.push({ name, kind: ext === "jpg" || ext === "png" ? "image" : "video" });
        continue;
      }
    }
    kept.push(line);
  }
  return { text: kept.join("\n").trim(), files };
}

/** 要发的整条消息：去掉首尾空白的文字，后面每个上传路径一行；空的不要 */
export function composeMessage(text: string, paths: string[]): string {
  return [text.trim(), ...paths].filter((s) => s !== "").join("\n");
}

/** 项目列表里的最后一句：发出的媒体显示成 [图片] / [视频]，不显示 Mac 上的路径（CreationProjectRow.preview） */
/** bp 报的进度：有中文才显示，英文原话换成 `fallback` */
export function stageText(stage: string | null | undefined, fallback: string): string {
  return stage != null && /[\u4e00-\u9fff]/.test(stage) ? stage : fallback;
}

/** 列表副标题：最后一句话以标题开头时去掉这段（和后面的标点、空白）；剩不下就空，调用方改显示版本 */
export function previewAfterTitle(title: string, preview: string): string {
  if (title === "" || !preview.startsWith(title)) return preview;
  return preview.slice(title.length).replace(/^[\s，。、：:,.·\-—]+/, "");
}

export function projectPreview(message: string): string {
  const parts = splitAttachments(message);
  const tags = parts.files.map((f) => (f.kind === "video" ? "[视频]" : "[图片]"));
  return [...tags, parts.text].filter((s) => s !== "").join(" ");
}

// MARK: 播放器

/** 暂停时 ← / → 走一帧的秒数；帧率取不到按 30fps */
export function frameStep(fps: number | null | undefined): number {
  return 1 / (fps != null && fps > 0 ? fps : 30);
}

/** 共用较长成片的时间轴。短片停在片尾，不能再调 play()，否则会从头播放。 */
export function compareTime(at: number, left: number, right: number) {
  const duration = Math.max(left, right);
  const position = Math.min(duration, Math.max(0, at));
  return { duration, position, left: Math.min(position, left), right: Math.min(position, right) };
}

// MARK: 引用（MaterialRef.swift 的 quote(at:)）

/** 引用一段：指向它的源文件（`segments/<id>.mjs`），AI 直接去改那一段 */
export function segmentQuote(version: string, s: CreationSegment): CreationQuote {
  return { kind: "segment", version, label: `${s.id} · ${version}`, segment: s.id, t0: s.t0, t1: s.t0 + s.dur, file: `segments/${s.id}.mjs` };
}

/** 引用成片的某一刻（在此刻提意见）；截下的那一帧另外放进 `image` */
export function frameQuote(version: string, output: string, at: number): CreationQuote {
  return { kind: "frame", version, label: `成片 ${at.toFixed(1)}s · ${version}`, at, file: output };
}

/** 时刻引用指向具体成片；分段的 file 是源码，不能拿它当视频地址。 */
export function quoteTarget(q: CreationQuote, versions: CreationVersion[]) {
  const version = versions.find(v => v.version === q.version);
  if (!version) return null;
  const output = (q.kind === 'frame' || q.kind === 'output') && q.file ? q.file : version.outputs[0];
  if (output && !version.outputs.includes(output)) return null;
  const timed = q.kind === 'frame' || q.kind === 'segment';
  if (timed && !output) return null;
  const at = q.kind === 'frame' ? q.at
    : q.kind === 'segment' ? q.t0 ?? version.segments.find(s => s.id === q.segment)?.t0 : 0;
  if (at == null || !Number.isFinite(at) || at < 0) return null;
  return { version: version.version, output, at };
}

/** 认同一处引用：种类、版本、哪段或哪个文件、哪一刻（ComposerModel 的 key） */
export function quoteKey(q: CreationQuote): string {
  return [q.kind, q.version, q.segment ?? q.file ?? "", q.at ?? ""].join("|");
}

/** 加一个引用；同一处已经引用过就不再加 */
export function addQuote(quotes: CreationQuote[], q: CreationQuote): CreationQuote[] {
  return quotes.some((x) => quoteKey(x) === quoteKey(q)) ? quotes : [...quotes, q];
}

/** 播放到的这一刻在哪一段 */
export function segmentAt(segments: CreationSegment[], t: number): CreationSegment | undefined {
  return segments.find((s) => t >= s.t0 && t < s.t0 + s.dur);
}
