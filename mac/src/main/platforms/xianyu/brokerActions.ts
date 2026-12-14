import { CLASSIFIED, brokerTodos, type SupplyMode } from "@shared/broker";
import {
  addCodes, listing, listings, order, orders, recentTimedOutRelays, recordUsedCode, setSkuMode, stockCount, upsertOrder,
} from "./brokerStore";
import { markPaid } from "./broker";

/// 闲鱼页「中介」tab 的数据和操作（IPC 进来）

export function brokerOverview(accountId: string) {
  const rows = listings(accountId).map((row) => ({ ...row, skus: row.skus.map((sku) => ({ ...sku, stock: stockCount(sku.myItemId, sku.skuKey) })) }));
  const list = orders(accountId, 300);
  const todos = brokerTodos(list, rows, recentTimedOutRelays(accountId, Date.now() - 24 * 3600_000));
  return { todos, listings: rows, orders: list };
}

export function brokerSetMode(myItemId: string, skuKey: string, mode: SupplyMode, content: string | null): void {
  if (mode === "reusable" && !content?.trim()) throw new Error("可重复发要先填发给买家的内容");
  setSkuMode(myItemId, skuKey, mode, mode === "reusable" ? content!.trim() : null);
}

export const brokerAddCodes = (myItemId: string, skuKey: string, text: string) => addCodes(myItemId, skuKey, text.split(/\r?\n/));

export const brokerMarkPaid = (orderId: string) => markPaid(orderId, Date.now());

/** 第一单转单收到的东西是什么：能重复发 → 存成这一档的内容；一次性 → 记成用过的码；不确定 → 只是不再问 */
export function brokerClassify(orderId: string, choice: "reusable" | "once" | "unsure"): void {
  const o = order(orderId);
  if (!o || !o.delivered) throw new Error("没有这一单，或者还没收到东西");
  if (choice === "reusable") setSkuMode(o.myItemId, o.skuKey, "reusable", o.delivered);
  if (choice === "once") recordUsedCode(o.myItemId, o.skuKey, o.delivered, o.orderId, Date.now());
  upsertOrder({ ...o, reason: CLASSIFIED });
}

/** 要你处理的单，你处理好了 */
export function brokerResolve(orderId: string): void {
  const o = order(orderId);
  if (o) upsertOrder({ ...o, state: "delivered", reason: `你手动处理了${o.reason ? `（${o.reason}）` : ""}`, deliveredAt: o.deliveredAt ?? Date.now() });
}

/** 原商品页地址（去付款） */
export function brokerSourceUrl(orderId: string): string {
  const o = order(orderId);
  const found = o ? listing(o.myItemId) : null;
  if (!found) throw new Error("没找到这一单对应的原商品");
  return `https://www.goofish.com/item?id=${found.listing.sourceItemId}`;
}

/** 给以后手机工作台的只读视图：待办 + 订单；发出去的码 / 链接不出本机，只说有没有、多长 */
export function brokerPublicView(accountId: string) {
  const { todos, orders: list } = brokerOverview(accountId);
  return {
    todos,
    orders: list.map(({ delivered, baseline: _baseline, ...rest }) => ({ ...rest, hasDelivered: Boolean(delivered), deliveredLength: delivered?.length ?? 0 })),
  };
}
