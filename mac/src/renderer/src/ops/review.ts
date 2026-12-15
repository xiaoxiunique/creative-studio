import { inTab, projectTabs } from "../creation/rules";
import { isActiveRun, type CreationProject } from "../creation/types";
import { nextAction, type Action } from "./board";
import { postingAccounts } from "./settings";
import type { OpsItem, PlanSummary, Topic } from "./types";

export const groups = {
  confirm: "成片待确认",
  retry: "发布待核对",
  redo: "制作失败",
} as const;
export type PendingAction = Exclude<Action, "none">;
export type Work = { key: string; plan: Topic; item: OpsItem };
export type Pending = Work & { action: PendingAction };
export type Scope = "all" | "pending" | "working";

/** 每个计划都可能有同一天的 #1。标题、标签和日期都不能代替条目 ID。 */
export function reviewIndex(plans: PlanSummary[]) {
  const byKey = new Map<string, Work>();
  const byProject = new Map<string, Work>();
  const pending: Pending[] = [];
  for (const { plan, items } of plans) {
    for (const item of items) {
      const work = { key: JSON.stringify([plan.name, item.id]), plan, item };
      byKey.set(work.key, work);
      if (item.project) byProject.set(item.project, work);
      const action = nextAction(item, plan.autoPublish);
      if (action !== "none") pending.push({ ...work, action });
    }
  }
  const order = Object.keys(groups);
  pending.sort((a, b) => order.indexOf(a.action) - order.indexOf(b.action)
    || (a.item.postAt || a.item.date).localeCompare(b.item.postAt || b.item.date)
    || a.key.localeCompare(b.key));
  return { byKey, byProject, pending };
}

/** 两端都能改排期。只校验这次要提交的对象，别把概览指标的刷新当成冲突。 */
export function reviewTarget(plan: Topic, item: OpsItem) {
  return JSON.stringify([plan.name, item.id, item.project, item.postAt || item.date + plan.postAt,
    postingAccounts(plan).map(a => [a.platform, a.accountId])]);
}

export function sameWork(expected: Work, current?: Work) {
  if (!current || current.plan.autoPublish !== expected.plan.autoPublish) return false;
  const { item: a, plan } = expected;
  const b = current.item;
  return reviewTarget(plan, a) === reviewTarget(current.plan, b)
    && a.status === b.status && a.latestVersion === b.latestVersion && a.confirmedVersion === b.confirmedVersion
    && JSON.stringify([a.copy, a.posts]) === JSON.stringify([b.copy, b.posts]);
}

/** 改过的成片重新进入待确认时，不能预览旧定稿却确认了新版。 */
export function previewVersion(item: OpsItem) {
  return item.status === "review" ? item.latestVersion : item.confirmedVersion ?? item.latestVersion;
}

export function isWorking(p: CreationProject) {
  return !!p.run && isActiveRun(p.run.status);
}

export function filterProjects(projects: CreationProject[], pending: Pending[], scope: Scope, tab: string, query: string) {
  const byName = new Map(projects.map(p => [p.name, p]));
  const working = projects.filter(isWorking);
  const pool = scope === "working" ? working : projects;
  const tabs = projectTabs(scope === "pending" ? pending.map(({ item }) => byName.get(item.project ?? "") ?? {}) : pool);
  const current = tabs.some(t => t.id === tab) ? tab : "";
  const q = query.trim().toLowerCase().replace(/^#/, "");
  const matches = (p?: CreationProject, extra = "") =>
    inTab(p ?? {}, current) && (!q || [p?.title, p?.name, ...p?.tags ?? [], extra].some(s => s?.toLowerCase().includes(q)));
  // 制作失败时可能还没有项目，仍可从「全部」或搜索找到并重做。
  const queue = pending.filter(({ item, plan }) =>
    matches(byName.get(item.project ?? ""), [item.title, item.topic, plan.name, plan.product].join(" ")));
  const shown = pool.filter(p => matches(p));
  return { tabs, current, shown, queue, byName, counts: { all: projects.length, pending: pending.length, working: working.length } };
}
