import {
  LOW_STOCK, STALL_TO_BUYER, TRANSFER_TIMEOUT_MS, deliveryText, lineKey, matchOrderSku, nextTransfer, pickDelivery, planFulfillment,
  type BrokerOrder, type ChatLineView,
} from "@shared/broker";
import type { Order } from "./client";
import {
  answerRelay, enqueueRelay, expiredRelays, listing, markRelaySent, markRelayTimedOut, order as storedOrder, orders as storedOrders,
  relayHead, sellersWithUnsentRelay, stockCount, takeCodes, upsertOrder,
} from "./brokerStore";

/// 闲鱼中介的运行时：轮询卖出订单，按每档的货源方式发货（可重复发 / 库存自己发，转单交给 transfer 流程）。
/// 依赖都从参数进来（BrokerDeps），测试用假的；真接口在 index.ts 里组装。

export interface BrokerDeps {
  /** 发货页的「规格」值；读不到 null */
  orderSpec(accountId: string, orderId: string): Promise<string | null>;
  /** 在「我的商品 + 买家」的会话里发一句 */
  send(target: { itemId: string; peerId: string }, text: string, accountId: string): Promise<{ ok: boolean; error?: string }>;
  /** 虚拟发货 */
  consign(orderId: string, accountId: string): Promise<void>;
  notify(title: string, body: string): void;
  now(): number;
}

const cents = (amount: string) => Math.round((Number(amount) || 0) * 100);

/** 处理一单卖出：只管中介商品、要发货、还没记过的单 */
export async function handleOrder(accountId: string, order: Order, deps: BrokerDeps): Promise<void> {
  const known = storedOrder(order.orderId);
  if (known) {
    // 还没交付的单，买家退款了 / 订单不用发货了：别再让你去付款
    const active = known.state === "queued" || known.state === "waiting_payment" || known.state === "paid";
    if (active && (order.inRefund || !order.needsShipping)) {
      const reason = order.inRefund ? "买家退款了，别去原卖家那里付款（付了的话找原卖家退）" : `订单变成「${order.status}」，不用发货了，别去付款`;
      upsertOrder({ ...known, state: "needs_you", reason });
      deps.notify(`闲鱼中介 · ${order.itemTitle}`, reason);
    }
    return;
  }
  if (!order.needsShipping) return;
  const found = listing(order.itemId);
  if (!found) return;
  const spec = found.skus.length === 1 && found.skus[0].skuKey === "" ? null : await deps.orderSpec(accountId, order.orderId);
  const skuKey = matchOrderSku(found.skus, spec);
  const sku = skuKey === null ? null : found.skus.find((row) => row.skuKey === skuKey) ?? null;
  const quantity = Math.max(1, order.buyNum);
  const record: BrokerOrder = {
    orderId: order.orderId, accountId, myItemId: order.itemId, skuKey: skuKey ?? (spec ?? ""), quantity, mode: sku?.mode ?? "transfer",
    state: "queued", reason: null, delivered: null, priceCent: cents(order.amount), costCent: 0, createdAt: deps.now(), paidAt: null, deliveredAt: null,
    buyerId: order.buyerId, baseline: null, stalledAt: null,
  };
  const title = `闲鱼中介 · ${order.itemTitle}`;
  const plan = planFulfillment(sku, quantity, sku ? stockCount(sku.myItemId, sku.skuKey) : 0);

  if (plan.kind === "needs_you") {
    upsertOrder({ ...record, state: "needs_you", reason: plan.reason });
    deps.notify(title, `${plan.reason}，去薯薯处理（买家 ${order.buyerNick}）`);
    return;
  }
  if (plan.kind === "transfer") {
    upsertOrder({ ...record, mode: "transfer", state: "queued" });
    return;
  }
  const codes = plan.codes > 0 ? takeCodes(sku!.myItemId, sku!.skuKey, plan.codes, order.orderId) : [];
  if (codes === null) {
    upsertOrder({ ...record, mode: "transfer", state: "queued" });
    return;
  }
  const text = deliveryText(plan.text, codes);
  const sent = await deps.send({ itemId: order.itemId, peerId: order.buyerId }, text, accountId);
  if (!sent.ok) {
    upsertOrder({ ...record, state: "needs_you", delivered: text, reason: `发给买家没发出去：${sent.error ?? "不知道为什么"}` });
    deps.notify(title, `发给买家没发出去，去薯薯处理（买家 ${order.buyerNick}）`);
    return;
  }
  try {
    await deps.consign(order.orderId, accountId);
  } catch (error) {
    upsertOrder({ ...record, state: "needs_you", delivered: text, deliveredAt: deps.now(), reason: `已发给买家，但标记发货失败：${error instanceof Error ? error.message : String(error)}` });
    deps.notify(title, "已发给买家，但闲鱼上标记发货失败，去订单里手动点发货");
    return;
  }
  upsertOrder({ ...record, state: "delivered", delivered: text, deliveredAt: deps.now() });
  if (sku!.mode === "stock") {
    const left = stockCount(sku!.myItemId, sku!.skuKey);
    if (left <= LOW_STOCK) deps.notify(title, `「${sku!.skuKey || "这个商品"}」库存只剩 ${left} 个，该补货了`);
  }
}

// —— 转单 ——

export interface TransferDeps extends BrokerDeps {
  /** 在某个号的客服页里打开「这个商品 + 这个人」的会话 */
  openChat(accountId: string, itemId: string, peerId: string): Promise<{ ok: true; session: string } | { ok: false; error: string }>;
  /** 客服页当前停在哪个会话、里面的消息（旧 → 新）；页面没好是 null。调用方要核对是不是原卖家的会话 */
  lines(accountId: string): Promise<{ key: string; peerId: string; lines: ChatLineView[] } | null>;
  /** 这个原卖家有转问在等回复（他的下一句可能是回答，不能当货） */
  relayBusy(sellerId: string): boolean;
  /** 卖货号去原卖家那里买货用哪个号 */
  buyerAccount(accountId: string): string;
  /** 打开原卖家会话后等多久再记基线（对方的自动欢迎语先到） */
  settleMs: number;
}

/** 你在待办里点了「我付好了」 */
export function markPaid(orderId: string, now: number): void {
  const o = storedOrder(orderId);
  if (o && o.state === "waiting_payment") upsertOrder({ ...o, state: "paid", paidAt: now });
}

/** 打开原卖家的会话读消息；读到的不是这个原卖家、这个商品的会话（窗口被别的操作切走了）就当没读到 */
async function readSource(accountId: string, sourceItemId: string, sellerId: string, deps: TransferDeps): Promise<ChatLineView[] | null> {
  const buyer = deps.buyerAccount(accountId);
  const opened = await deps.openChat(buyer, sourceItemId, sellerId);
  if (!opened.ok) return null;
  const view = await deps.lines(buyer);
  if (!view || !view.key.endsWith(`#${sourceItemId}`) || view.peerId !== sellerId) return null;
  return view.lines;
}

async function sourceLines(o: BrokerOrder, deps: TransferDeps): Promise<ChatLineView[] | null> {
  const found = listing(o.myItemId);
  return found ? await readSource(o.accountId, found.listing.sourceItemId, found.listing.sourceSellerId, deps) : null;
}

/** 转单推进一步（每次轮询调）：排到的单去付款；等付款 / 付了的单看原卖家发货了没有，发了就转给买家 */
export async function advanceTransfers(accountId: string, deps: TransferDeps): Promise<void> {
  const all = storedOrders(accountId, 500);
  const sellerOf = (myItemId: string) => listing(myItemId)?.listing.sourceSellerId ?? myItemId;

  for (const orderId of nextTransfer(all, sellerOf, deps.relayBusy)) {
    const o = storedOrder(orderId)!;
    const found = listing(o.myItemId);
    if (!found) continue;
    if (!(await readSource(accountId, found.listing.sourceItemId, found.listing.sourceSellerId, deps))) continue;
    if (deps.settleMs > 0) await new Promise((resolve) => setTimeout(resolve, deps.settleMs));
    const lines = await readSource(accountId, found.listing.sourceItemId, found.listing.sourceSellerId, deps);
    if (!lines) continue;
    upsertOrder({ ...o, state: "waiting_payment", baseline: JSON.stringify(lines.map(lineKey)) });
    const sourceKey = found.skus.find((sku) => sku.skuKey === o.skuKey)?.sourceSkuKey ?? o.skuKey;
    deps.notify(`闲鱼中介 · 去付款`, `去「${found.listing.sourceSeller}」那里买${sourceKey ? `「${sourceKey}」` : ""} ${o.quantity} 件，付好在薯薯待办里点「我付好了」`);
  }

  // 只看你点过「我付好了」的单：没付钱之前原卖家说什么都不当货
  for (const o of storedOrders(accountId, 500).filter((x) => x.mode === "transfer" && x.state === "paid")) {
    const lines = await sourceLines(o, deps);
    if (!lines) continue;
    const got = pickDelivery(JSON.parse(o.baseline ?? "[]") as string[], lines);
    const title = "闲鱼中介 · 转单";
    if (got?.kind === "ask") {
      upsertOrder({ ...o, state: "needs_you", reason: got.reason });
      deps.notify(title, got.reason);
      continue;
    }
    if (got?.kind === "text") {
      const sent = await deps.send({ itemId: o.myItemId, peerId: o.buyerId }, got.text, accountId);
      if (!sent.ok) {
        upsertOrder({ ...o, state: "needs_you", delivered: got.text, reason: `原卖家的货到了，但转给买家没发出去：${sent.error ?? ""}` });
        deps.notify(title, "原卖家的货到了，但转给买家没发出去，去薯薯处理");
        continue;
      }
      try {
        await deps.consign(o.orderId, accountId);
        upsertOrder({ ...o, state: "delivered", delivered: got.text, deliveredAt: deps.now(), paidAt: o.paidAt ?? deps.now() });
      } catch (error) {
        upsertOrder({ ...o, state: "needs_you", delivered: got.text, deliveredAt: deps.now(), reason: `已转给买家，但标记发货失败：${error instanceof Error ? error.message : String(error)}` });
        deps.notify(title, "已转给买家，但闲鱼上标记发货失败，去订单里手动点发货");
      }
      continue;
    }
    // 付款后 15 分钟还没货：提醒你、给买家回一句，只一次
    if (o.state === "paid" && o.paidAt !== null && !o.stalledAt && deps.now() - o.paidAt > TRANSFER_TIMEOUT_MS) {
      upsertOrder({ ...o, stalledAt: deps.now() });
      deps.notify(title, `付款 15 分钟了原卖家还没发货（${listing(o.myItemId)?.listing.sourceSeller ?? "原卖家"}），去催一下`);
      await deps.send({ itemId: o.myItemId, peerId: o.buyerId }, STALL_TO_BUYER, accountId);
    }
  }
}

// —— 转问原卖家 ——

export interface RelayDeps {
  send(target: { itemId: string; peerId: string }, text: string, accountId: string): Promise<{ ok: boolean; error?: string }>;
  notify(title: string, body: string): void;
  now(): number;
  buyerAccount(accountId: string): string;
  /** 把原卖家的回答整理成你的口吻；失败返回 null（就原样转） */
  rewrite(question: string, answer: string): Promise<string | null>;
  /** 问答记进这个商品的资料 */
  saveQa(myItemId: string, question: string, answer: string): void;
  /** 这个原卖家正在转单（他的话算发货） */
  transferActive(sellerId: string): boolean;
  /** 记进回复记录（转述给买家 / 你回过了没转） */
  log?(accountId: string, session: string, kind: "relay_forward" | "dropped", text: string, note?: string): void;
  /** 转问之后你在这个买家会话里亲自回过没有 */
  repliedByHand?(accountId: string, session: string, since: number): boolean;
}

async function sendHead(sellerId: string, deps: RelayDeps): Promise<void> {
  const head = relayHead(sellerId);
  if (!head || head.sentAt !== null) return;
  // 原卖家正在转单：他的下一句是货，问题先排着，转单完了再问
  if (deps.transferActive(sellerId)) return;
  const found = listing(head.myItemId);
  if (!found) {
    markRelayTimedOut(head.id, deps.now());
    return;
  }
  const sent = await deps.send({ itemId: found.listing.sourceItemId, peerId: sellerId }, head.text, deps.buyerAccount(head.accountId));
  if (sent.ok) markRelaySent(head.id, deps.now());
  else deps.notify("闲鱼中介 · 转问", `转问原卖家没发出去：${sent.error ?? ""}`);
}

/** bp 答不上来的问题：这个商品有原卖家、有转单的档，就原样转问原卖家（一次一个）；返回 false 表示不归中介管 */
export async function relayQuestion(accountId: string, buyer: { session: string; itemId: string; peerId: string }, text: string, deps: RelayDeps): Promise<boolean> {
  const found = listing(buyer.itemId);
  if (!found || !found.skus.some((sku) => sku.mode === "transfer") || !buyer.peerId) return false;
  enqueueRelay({ accountId, sellerId: found.listing.sourceSellerId, buyerSession: buyer.session, buyerPeer: buyer.peerId, myItemId: buyer.itemId, text }, deps.now());
  await sendHead(found.listing.sourceSellerId, deps);
  return true;
}

/** 原卖家那边来了话：正在转单就不当回复；否则配给队首，转述给买家、记进资料，再发下一个 */
export async function onSourceMessage(
  _accountId: string, event: { direction: string; text: string; itemId?: string; peerId?: string; card?: boolean; system?: boolean }, deps: RelayDeps,
): Promise<void> {
  if (event.direction !== "in" || event.card || event.system || !event.peerId) return;
  const sellerId = event.peerId;
  if (deps.transferActive(sellerId)) return;
  const item = answerRelay(sellerId, event.text, deps.now());
  if (!item) return;
  if (deps.repliedByHand?.(item.accountId, item.buyerSession, item.createdAt)) {
    deps.log?.(item.accountId, item.buyerSession, "dropped", event.text, "原卖家回了，你已经亲自回过买家，不再转");
  } else {
    const text = (await deps.rewrite(item.text, event.text).catch(() => null)) ?? event.text;
    const sent = await deps.send({ itemId: item.myItemId, peerId: item.buyerPeer }, text, item.accountId);
    if (!sent.ok) deps.notify("闲鱼中介 · 转问", `原卖家回了，但转给买家没发出去：${sent.error ?? ""}`);
    else deps.log?.(item.accountId, item.buyerSession, "relay_forward", text);
  }
  deps.saveQa(item.myItemId, item.text, event.text);
  await sendHead(sellerId, deps);
}

/** 每次轮询：转问超过 30 分钟没回的提醒你一次、算结束；还没发出去的队首（转单期间排着的、上次没发成的）发出去 */
export async function sweepRelays(deps: RelayDeps): Promise<void> {
  for (const item of expiredRelays(deps.now())) {
    markRelayTimedOut(item.id, deps.now());
    deps.notify("闲鱼中介 · 转问", `原卖家 30 分钟没回：「${item.text.slice(0, 40)}」，你来回买家吧`);
  }
  for (const sellerId of sellersWithUnsentRelay()) await sendHead(sellerId, deps);
}
