import type { Account } from "@shared/types";
import { riskSignals } from "@shared/broker";
import { forkDraftFrom, type ForkSource } from "@shared/xianyu-fork";
import { hasItemProfile } from "@shared/xianyu-reply";
import { store } from "../../accounts/store";
import { jobs } from "../../jobs";
import { brokerClassify, brokerMarkPaid, brokerOverview, brokerResolve } from "./brokerActions";
import { loadBrokerSettings } from "./brokerSettings";
import { listing, order } from "./brokerStore";
import { publishFork, readForkSource, rewriteForkCopy, type ForkPublishInput } from "./fork";
import { xianyuIm } from "./im";
import { listXianyuManageItems } from "./items";
import { loadXianyuReplyConfig, saveXianyuReplyConfig } from "./replyConfig";
import { xianyuDayStats } from "./replyLog";

/// 口袋工坊「闲鱼助手」背后的实现（经 amux → 薯薯 MCP 调过来）：每个号的客服状态和开关、fork 同款、中介待办。
/// 手机那边一次调用 15 秒内要回，bp 改写、发布做成后台任务（jobs），手机隔几秒来查。

const startOfToday = () => new Date().setHours(0, 0, 0, 0);

/** 每个闲鱼号：客服在不在跑、开关、今天的数、中介待办几件 */
export function xianyuPhoneStatus() {
  return store.summaries().filter((summary) => summary.account.platform === "xianyu").map(({ account, health }) => {
    const config = loadXianyuReplyConfig(account.id);
    const status = xianyuIm.statusOf(account.id);
    const broker = brokerOverview(account.id);
    return {
      accountId: account.id,
      nickname: account.nickname,
      health,
      running: Boolean(status?.open),
      loggedOut: Boolean(status?.loggedOut),
      lastError: status?.lastError ?? null,
      autoReply: config.enabled,
      bp: config.bp.enabled,
      today: xianyuDayStats(account.id, startOfToday()),
      todos: broker.todos.length,
      listings: broker.listings.length,
    };
  });
}

/** 开关自动回复 / bp 回复；打开自动回复时客服窗口在后台开起来（和客服页点保存一样） */
export function setXianyuAutoReply(accountId: string, change: { enabled?: boolean; bp?: boolean }) {
  const config = loadXianyuReplyConfig(accountId);
  const saved = saveXianyuReplyConfig(accountId, {
    ...config,
    enabled: change.enabled ?? config.enabled,
    bp: { ...config.bp, enabled: change.bp ?? config.bp.enabled },
  });
  xianyuIm.reloadConfig(accountId);
  if (saved.enabled) xianyuIm.startEnabled(accountId);
  return { autoReply: saved.enabled, bp: saved.bp.enabled };
}

/** 在售商品，带上资料写没写、是不是 fork 来的（中介商品） */
export async function xianyuPhoneItems(accountId: string, refresh: boolean) {
  const { bp } = loadXianyuReplyConfig(accountId);
  return (await listXianyuManageItems(accountId, refresh))
    .filter((item) => item.status === "onSale")
    .map((item) => ({ ...item, hasProfile: hasItemProfile(bp, item.id), fork: listing(item.id) !== null }));
}

/** 读要 fork 的商品，顺带给出按中介设置加好价的草稿和风险提醒 */
export async function prepareFork(account: Account, link: string) {
  const source = await readForkSource(account, link);
  const { markup } = loadBrokerSettings(account.id);
  return { source, draft: forkDraftFrom(source, markup), risks: riskSignals(source), markup };
}

export const startForkRewrite = (account: Account, source: ForkSource) => jobs.start("rewrite", () => rewriteForkCopy(account, source));

export const startForkPublish = (account: Account, input: ForkPublishInput) => jobs.start("publish", () => publishFork(account, input));

export const jobStatus = (id: string) => jobs.get(id);

export type BrokerPhoneAction = "paid" | "reusable" | "once" | "unsure" | "resolved";

/** 中介待办的几个按钮；订单得是这个号的 */
export function brokerPhoneAction(accountId: string, orderId: string, action: BrokerPhoneAction): void {
  const found = order(orderId);
  if (!found || found.accountId !== accountId) throw new Error("这个号没有这一单");
  if (action === "paid") brokerMarkPaid(orderId);
  else if (action === "resolved") brokerResolve(orderId);
  else brokerClassify(orderId, action);
}
