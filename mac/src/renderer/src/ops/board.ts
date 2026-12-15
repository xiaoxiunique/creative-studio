/** 运营看板的纯逻辑：一条走到哪一步、显示什么状态、要用户做什么。不碰 DOM，bun 测试直接引入 */
import { versionTitle } from "../creation/rules";
import type { OpsItem, PlanSummary, TopicDetail } from "./types";

export const STEPS = ["定题", "写稿", "做视频", "待发", "已发"];

export function stepIndex(item: OpsItem): number {
  switch (item.status) {
    case "planned":
      return Object.values(item.copy).some((c) => c.title) ? 1 : 0;
    case "generating":
      return 2;
    case "posted":
      return 4;
    case "failed":
      // 视频没做出来（什么都还没排到平台上）停在「做视频」
      return canRedo(item) ? 2 : 3;
    default:
      return 3;
  }
}

/** `HH:MM`，没有就空 */
export const timeOf = (postAt: string): string => postAt.slice(11, 16);

export function statusLabel(item: OpsItem, autoPublish: boolean): string {
  switch (item.status) {
    case "planned": return item.redoFrom ? "重做排队中" : "已排期";
    case "generating": return "做视频中";
    case "review": return autoPublish ? "将自动发布" : "等你确认";
    case "confirmed": return "已确认";
    case "posting": return "发布中";
    case "posted": return "已发";
    case "failed": return canRedo(item) ? "没做出来" : "没发成";
    case "unclear": return "结果不明";
    case "skipped": return "没发";
  }
}

export type Action = "confirm" | "retry" | "redo" | "none";

/** 能重发的平台：没发成的，和不确定发没发出去的（amux 重发前先去平台上找） */
export function retryable(item: OpsItem): string[] {
  return Object.entries(item.posts).filter(([, p]) => p.status === "failed" || p.status === "unclear").map(([k]) => k);
}

export function nextAction(item: OpsItem, autoPublish: boolean): Action {
  if (item.status === "review" && !autoPublish) return "confirm";
  if ((item.status === "failed" || item.status === "unclear") && retryable(item).length > 0) return "retry";
  // 重做以前确认过的作品时，服务端保留了 planned 占位；仍属于制作失败。
  if (item.status === "failed" && canRedo(item)) return "redo";
  return "none";
}

/** 能重做：视频没做出来，或做出来了但哪个平台都还没发（和 amux 的 redo_item 一样） */
export function canRedo(item: OpsItem): boolean {
  return ["failed", "review", "confirmed"].includes(item.status) && Object.values(item.posts).every((p) => p.status === "planned");
}

/** 「确认的是第 1 版（最新是第 3 版）」；没有版本就空 */
export function versionLine(item: OpsItem): string {
  const { confirmedVersion: c, latestVersion: l } = item;
  if (c) return c === l || !l ? `确认的是${versionTitle(c)}` : `确认的是${versionTitle(c)}（最新是${versionTitle(l)}）`;
  return l ? `最新是${versionTitle(l)}` : "";
}

/** 换题只对明天以后、还没开始做的有用（运营 AI 只排明天起；做着的视频换题会让新标题配旧视频） */
export function canSwap(item: OpsItem, today: string): boolean {
  return item.status === "planned" && item.project === null && item.date > today;
}

/** 这一天要发的（按现在排到的时间算，顺延过的跟着走），时间先后 */
export function itemsOn(items: OpsItem[], date: string): OpsItem[] {
  return items
    .filter((i) => (i.postAt ? i.postAt.slice(0, 10) : i.date) === date)
    .sort((a, b) => a.postAt.localeCompare(b.postAt));
}

/** 本地日期 `YYYY-MM-DD` */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 排期 tab 的角标：要你动手的条数（确认、重发、重做） */
export function needsYou(items: OpsItem[], autoPublish: boolean): number {
  return items.filter((i) => nextAction(i, autoPublish) !== "none").length;
}

/** 详情只含昨天以来和未结项的条目。复用列表里的归档，不让旧快照覆盖刚取到的详情。 */
export function withHistory(detail: TopicDetail, summaries: PlanSummary[]): TopicDetail {
  const summary = summaries.find(s => s.plan.name === detail.plan.name);
  if (!summary) return detail;
  const seen = new Set(detail.items.map(i => i.id));
  const archived = summary.items.filter(i => (i.status === "posted" || i.status === "skipped") && !seen.has(i.id));
  return archived.length ? { ...detail, items: [...detail.items, ...archived] } : detail;
}

/** 已发：至少一个平台发出去了的，新的在前。旧计划可能只有整条的发布结果。 */
export function postedItems(items: OpsItem[]): OpsItem[] {
  return items.filter((i) => i.status === "posted" || Object.values(i.posts).some((p) => p.status === "posted"))
    .sort((a, b) => (b.postAt || b.date).localeCompare(a.postAt || a.date));
}

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function daysFrom(start: Date, n: number): { date: string; weekday: string }[] {
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + k);
    return { date: localDate(d), weekday: WEEKDAY[d.getDay()] };
  });
}

/** 一周 7 天：从昨天起（昨天发的还能看到结果），`page` 往前往后翻 7 天 */
export function weekDays(now: Date, page: number): { date: string; weekday: string }[] {
  return daysFrom(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1 + page * 7), 7);
}

/** 明天起 n 天 */
export function nextDays(now: Date, n: number): { date: string; weekday: string }[] {
  return daysFrom(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), n);
}
