import { expect, test } from "bun:test";
import { brokerTodos, conversationRole, nextTransfer, pickDelivery, type BrokerOrder, type ChatLineView } from "../src/shared/broker";
import { parseMtopJson } from "../src/main/platforms/xianyu/client";
import { advanceTransfers, handleOrder, markPaid, relayQuestion, type RelayDeps, type TransferDeps } from "../src/main/platforms/xianyu/broker";
import { addCodes, enqueueRelay, markRelaySent, order, recordUsedCode, saveListing, stockCount, takeCodes, upsertOrder } from "../src/main/platforms/xianyu/brokerStore";
import type { Order } from "../src/main/platforms/xianyu/client";

const line = (dir: "in" | "out", text: string, extra: Partial<ChatLineView> = {}): ChatLineView => ({ dir, text, card: false, system: false, ...extra });
const tOrder = (orderId: string, myItemId: string, accountId: string, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  orderId, accountId, myItemId, skuKey: "", quantity: 1, mode: "transfer", state: "queued", reason: null, delivered: null,
  priceCent: 1500, costCent: 0, createdAt: 100, paidAt: null, deliveredAt: null, buyerId: "555", baseline: null, stalledAt: null, ...extra,
});
const listingOf = (myItemId: string, accountId: string, seller: string, skuKey = "", sourceSkuKey = "") =>
  saveListing({ myItemId, accountId, sourceItemId: `src${myItemId}`, sourceSellerId: seller, sourceSeller: "原店", createdAt: 1 },
    [{ myItemId, skuKey, sourceSkuKey, mode: "transfer", content: null }]);

function deps(view: { key: string; peerId: string; lines: ChatLineView[] }[]) {
  const sent: { target: { itemId: string; peerId: string }; text: string }[] = [];
  const consigned: string[] = [];
  const notices: string[] = [];
  let call = 0;
  const d: TransferDeps = {
    orderSpec: async () => null,
    send: async (target, text) => { sent.push({ target, text }); return { ok: true }; },
    consign: async (id) => { consigned.push(id); },
    notify: (_t, body) => { notices.push(body); },
    now: () => 9000,
    openChat: async (_a, itemId) => ({ ok: true as const, session: `店#${itemId}` }),
    lines: async () => view[Math.min(call++, view.length - 1)],
    buyerAccount: (a) => a,
    settleMs: 0,
    relayBusy: () => false,
  };
  return { d, sent, consigned, notices };
}

// C1：读到的不是原卖家的会话，不记基线、不认货
test("C1 读消息时停在别的会话（买家 A 的）：不记基线、不转、不发货", async () => {
  listingOf("c1", "xianyu:c1", "SELLER");
  upsertOrder(tOrder("c1o", "c1", "xianyu:c1"));
  const wrong = { key: "买家A#c1", peerId: "BUYER_A", lines: [line("in", "我的码呢")] };
  const run = deps([wrong]);
  await advanceTransfers("xianyu:c1", run.d);
  expect(order("c1o")!.state).toBe("queued");
  expect(order("c1o")!.baseline).toBeNull();
});

test("C1 基线对不上（会话内容整个变了）：不猜，交给你", () => {
  expect(pickDelivery(["in:A", "out:B"], [line("in", "X"), line("out", "Y"), line("in", "Z")])).toMatchObject({ kind: "ask" });
});

// C2：转问在等回复时不开始转单；转单没付款前不认货；转单进行中不发新的转问
test("C2 这个原卖家有转问在等回复：转单不进「去付款」", () => {
  const list = [tOrder("q1", "c2a", "a", { createdAt: 1 })];
  expect(nextTransfer(list, () => "S", (seller) => seller === "S")).toEqual([]);
  expect(nextTransfer(list, () => "S", () => false)).toEqual(["q1"]);
});

test("C2 还在「等你付款」：原卖家来话不转、不发货；你点了「我付好了」才认", async () => {
  listingOf("c2", "xianyu:c2", "S2");
  upsertOrder(tOrder("c2o", "c2", "xianyu:c2", { state: "waiting_payment", baseline: JSON.stringify(["in:[卡片]"]) }));
  const view = { key: "原店#srcc2", peerId: "S2", lines: [line("in", "[卡片]"), line("in", "亲在吗")] };
  const run = deps([view]);
  await advanceTransfers("xianyu:c2", run.d);
  expect(run.sent).toEqual([]);
  expect(order("c2o")!.state).toBe("waiting_payment");
  markPaid("c2o", 9500);
  await advanceTransfers("xianyu:c2", run.d);
  expect(run.sent.map((s) => s.text)).toEqual(["亲在吗"]);
});

test("C2 原卖家正在转单：新的转问排着，不发出去", async () => {
  listingOf("c2r", "xianyu:c2r", "S2R");
  const sent: string[] = [];
  const relay: RelayDeps = {
    send: async (_t, text) => { sent.push(text); return { ok: true }; }, notify: () => {}, now: () => 1, buyerAccount: (a) => a,
    rewrite: async () => null, saveQa: () => {}, transferActive: () => true,
  };
  expect(await relayQuestion("xianyu:c2r", { session: "甲#c2r", itemId: "c2r", peerId: "p" }, "问题", relay)).toBe(true);
  expect(sent).toEqual([]);
});

// I1：只有中介的原商品会话才算「我是买家」
test("I1 会话角色只看是不是中介的原商品：已卖出 / 新商品 / 别的会话照常自动回复", () => {
  const sources = new Set(["src1"]);
  expect(conversationRole("src1", sources)).toBe("buyer");
  expect(conversationRole("1088617066010", sources)).toBe("seller");
  expect(conversationRole(undefined, sources)).toBe("unknown");
});

// I3：买家退款 / 订单不用发了：别让你去付款
test("I3 排队中的转单，买家退款了：转成要你处理并通知，不会再出「去付款」", async () => {
  listingOf("i3", "xianyu:i3", "S3");
  upsertOrder(tOrder("i3o", "i3", "xianyu:i3"));
  const run = deps([{ key: "x", peerId: "y", lines: [] }]);
  const refunded: Order = { orderId: "i3o", itemId: "i3", itemTitle: "t", status: "退款中", buyerId: "555", buyerNick: "买家", buyNum: 1, amount: "15", inRefund: true, needsShipping: false };
  await handleOrder("xianyu:i3", refunded, run.d);
  expect(order("i3o")).toMatchObject({ state: "needs_you" });
  expect(order("i3o")!.reason).toContain("退款");
  expect(run.notices.length).toBe(1);
});

// I4：图片当卡片（不猜）；订单系统行跳过
test("I4 基线后先来一条系统消息（已付款），再来文字：跳过系统消息，认文字；图片（card）不猜", () => {
  expect(pickDelivery([], [line("in", "买家已付款", { system: true }), line("in", "码：X")])).toEqual({ kind: "text", text: "码：X" });
  expect(pickDelivery([], [line("in", "[图片]", { card: true }), line("in", "收到请确认")])).toMatchObject({ kind: "ask" });
});

// I5：嵌在字符串里的 JSON 不被改坏
test("I5 字符串里嵌着的大数字不动，外面的大数字照样按字符串读", () => {
  const text = "{\"orderId\":3317230596121009595,\"trackParams\":\"{\\\"orderId\\\":3317230596121009595,\\\"x\\\":1}\"}";
  const parsed = parseMtopJson(text);
  expect(parsed.orderId).toBe("3317230596121009595");
  expect(parsed.trackParams).toBe("{\"orderId\":3317230596121009595,\"x\":1}");
});

// I6：去付款写原商品的规格名
test("I6 去付款的待办写原商品那一档的名字（你改过名也不会买错）", () => {
  const rows = [{ listing: { myItemId: "i6", accountId: "a", sourceItemId: "s", sourceSellerId: "S", sourceSeller: "原店", createdAt: 1 },
    skus: [{ myItemId: "i6", skuKey: "3 个月", sourceSkuKey: "3个月 本地投屏", mode: "transfer" as const, content: null, stock: 0 }] }];
  const todos = brokerTodos([tOrder("i6o", "i6", "a", { skuKey: "3 个月", state: "waiting_payment" })], rows, []);
  expect(todos[0].text).toContain("3个月 本地投屏");
});

// M3（提为重要）：一次性的码绝不再发
test("M3 分类「一次性」时，这个码之前作为库存粘贴过：标成用过，不会再发给别人；多行内容逐行记", () => {
  saveListing({ myItemId: "m3", accountId: "a", sourceItemId: "s", sourceSellerId: "S", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "m3", skuKey: "", sourceSkuKey: "", mode: "stock", content: null }]);
  addCodes("m3", "", ["ABC", "DEF"]);
  recordUsedCode("m3", "", "卡密：\nABC", "o-m3", 1);
  expect(stockCount("m3", "")).toBe(1);
  expect(takeCodes("m3", "", 1, "o-next")).toEqual(["DEF"]);
});

void enqueueRelay; void markRelaySent;

import { sweepRelays } from "../src/main/platforms/xianyu/broker";

test("转单期间排着的转问：转单结束后下一次轮询发出去（发失败的也会重试）", async () => {
  listingOf("c2s", "xianyu:c2s", "S2S");
  const sent: string[] = [];
  let active = true;
  // 测试共用一个库，全局的 sweep 也会发前面测试留下的；只记发给 S2S 的
  const relay: RelayDeps = {
    send: async (t, text) => { if (t.peerId === "S2S") sent.push(text); return { ok: true }; }, notify: () => {}, now: () => 1, buyerAccount: (a) => a,
    rewrite: async () => null, saveQa: () => {}, transferActive: () => active,
  };
  await relayQuestion("xianyu:c2s", { session: "甲#c2s", itemId: "c2s", peerId: "p" }, "排着的问题", relay);
  expect(sent).toEqual([]);
  active = false;
  await sweepRelays(relay);
  expect(sent).toEqual(["排着的问题"]);
});
