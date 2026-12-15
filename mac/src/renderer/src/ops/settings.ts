/** 选题设置页的纯逻辑：选题 ↔ 表单，以及一条该填哪些平台的文案。不碰 DOM，bun 测试直接引入 */
import type { PublishAccount } from "../creation/types";
import { PLATFORMS } from "../creation/rules";
import type { OpsItem, Topic, TopicAccount } from "./types";

/** 与 PlanConfig::accounts 一致。仅展示时补齐旧计划的单一账号，保留原配置。 */
export function postingAccounts(t: Topic): TopicAccount[] {
  if (t.accounts.length || !t.accountId) return t.accounts;
  const prefix = t.accountId.split(":")[0];
  const platform = t.accountId.includes(":") && PLATFORMS.includes(prefix) ? prefix : "xiaohongshu";
  return [{ platform, accountId: t.accountId, nickname: t.nickname }];
}

export interface TopicForm {
  product: string;
  positioning: string;
  template: string;
  voice: string;
  perDay: string;
  weekday: string;
  weekend: string;
  categories: string;
  planAt: string;
  /** 平台 → 账号 id，空串是不发 */
  accounts: Record<string, string>;
}

/** 顿号、逗号、空格都算分隔 */
export const list = (s: string): string[] => s.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean);

export function formOf(t: Topic): TopicForm {
  return {
    product: t.product, positioning: t.positioning, template: t.template, voice: t.voice,
    perDay: String(t.perDay || ""), weekday: t.slots.weekday.join("、"), weekend: t.slots.weekend.join("、"),
    categories: t.categories.join("、"), planAt: t.planAt,
    accounts: Object.fromEntries(t.accounts.map((a) => [a.platform, a.accountId])),
  };
}

/** 表单改到选题上；表单里没有的字段（开关、目录、磁盘下限…）原样带回，保存是整份替换 */
export function applyForm(t: Topic, f: TopicForm, all: PublishAccount[]): Topic {
  const nickname = (id: string) =>
    all.find((a) => a.accountId === id)?.nickname ?? t.accounts.find((a) => a.accountId === id)?.nickname ?? "";
  return {
    ...t,
    product: f.product.trim(), positioning: f.positioning.trim(), template: f.template.trim(), voice: f.voice.trim(),
    perDay: Number(f.perDay) || 0, slots: { weekday: list(f.weekday), weekend: list(f.weekend) },
    categories: list(f.categories), planAt: f.planAt.trim(),
    accounts: Object.entries(f.accounts).filter(([, id]) => id).map(([platform, accountId]) => ({ platform, accountId, nickname: nickname(accountId) })),
  };
}

/** 抽屉里给哪些平台填文案：选题现在的账号（确认时照它发），加上已经发过或在发的 */
export function copyPlatforms(item: OpsItem, t: Topic): string[] {
  return [...new Set([...postingAccounts(t).map((a) => a.platform), ...Object.keys(item.posts)])];
}
