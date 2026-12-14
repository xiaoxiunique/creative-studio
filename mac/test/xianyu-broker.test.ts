import { expect, test } from "bun:test";
import { deliveryText, matchOrderSku, planFulfillment } from "../src/shared/broker";
import { parseMtopJson } from "../src/main/platforms/xianyu/client";
import { handleOrder, type BrokerDeps } from "../src/main/platforms/xianyu/broker";
import { addCodes, order as storedOrder, saveListing, setSkuMode, stockCount } from "../src/main/platforms/xianyu/brokerStore";
import type { Order } from "../src/main/platforms/xianyu/client";

test("mtop 响应里 16 位以上的整数（订单号）按字符串读，不丢精度；小数字照旧", () => {
  const parsed = parseMtopJson("{\"data\":{\"orderId\":3317230596121009595,\"itemId\":1088617066010,\"n\":12,\"s\":\"3317230596121009595\",\"neg\":-1.5}}");
  expect(parsed.data.orderId).toBe("3317230596121009595");
  expect(parsed.data.itemId).toBe(1088617066010);
  expect(parsed.data.n).toBe(12);
  expect(parsed.data.s).toBe("3317230596121009595");
  expect(parsed.data.neg).toBe(-1.5);
});

const sku = (skuKey: string, mode: "transfer" | "reusable" | "stock", content: string | null = null) =>
  ({ myItemId: "1", skuKey, sourceSkuKey: skuKey, mode, content });

test("订单对上哪一档：没规格的商品就是那一档；有规格按发货页的规格值；对不上返回 null", () => {
  expect(matchOrderSku([sku("", "transfer")], "AI办公提效工具")).toBe("");
  const skus = [sku("3 个月", "stock"), sku("终身", "reusable")];
  expect(matchOrderSku(skus, "终身")).toBe("终身");
  expect(matchOrderSku(skus, "时长:3 个月")).toBe("3 个月");
  expect(matchOrderSku(skus, "AI办公提效工具")).toBeNull();
  expect(matchOrderSku(skus, null)).toBeNull();
});

test("怎么发：可重复发有内容就发；没内容转单；库存够就取码，不够整单转单；没对上档要你处理", () => {
  expect(planFulfillment(sku("", "reusable", "https://pan/x"), 1, 0)).toEqual({ kind: "send", text: "https://pan/x", codes: 0 });
  expect(planFulfillment(sku("", "reusable"), 1, 0)).toEqual({ kind: "transfer" });
  expect(planFulfillment(sku("", "stock"), 2, 3)).toEqual({ kind: "send", text: null, codes: 2 });
  expect(planFulfillment(sku("", "stock"), 2, 1)).toEqual({ kind: "transfer" });
  expect(planFulfillment(sku("", "transfer"), 1, 9)).toEqual({ kind: "transfer" });
  expect(planFulfillment(null, 1, 0)).toEqual({ kind: "needs_you", reason: "这一单没对上是哪一档规格" });
  expect(deliveryText(null, ["A", "B"])).toBe("A\nB");
  expect(deliveryText("https://pan/x", [])).toBe("https://pan/x");
});

// —— 处理一单（真存储 + 假的发消息 / 发货） ——

const anOrder = (orderId: string, itemId: string, extra: Partial<Order> = {}): Order => ({
  orderId, itemId, itemTitle: "t", status: "等待卖家发货", buyerId: "555", buyerNick: "买家", buyNum: 1, amount: "15.00", inRefund: false, needsShipping: true, ...extra,
});

function fakeDeps(spec: string | null = null, sendOk = true) {
  const sent: { target: { itemId: string; peerId: string }; text: string }[] = [];
  const consigned: string[] = [];
  const notices: string[] = [];
  const deps: BrokerDeps = {
    orderSpec: async () => spec,
    send: async (target, text) => { sent.push({ target, text }); return sendOk ? { ok: true } : { ok: false, error: "页面没反应" }; },
    consign: async (orderId) => { consigned.push(orderId); },
    notify: (title, body) => { notices.push(`${title}：${body}`); },
    now: () => 9000,
  };
  return { deps, sent, consigned, notices };
}

const listingFor = (myItemId: string, skus: ReturnType<typeof sku>[]) =>
  saveListing({ myItemId, accountId: "xianyu:me", sourceItemId: "s" + myItemId, sourceSellerId: "77", sourceSeller: "原店", createdAt: 1 }, skus.map((row) => ({ ...row, myItemId })));

test("库存档：取码发给买家、虚拟发货、记成已交付；同一单再来不重复发；库存剩不多提醒补货", async () => {
  listingFor("501", [sku("", "stock")]);
  addCodes("501", "", ["K1", "K2", "K3"]);
  const { deps, sent, consigned, notices } = fakeDeps();
  await handleOrder("xianyu:me", anOrder("o-501", "501"), deps);
  expect(sent).toEqual([{ target: { itemId: "501", peerId: "555" }, text: "K1" }]);
  expect(consigned).toEqual(["o-501"]);
  expect(storedOrder("o-501")).toMatchObject({ state: "delivered", delivered: "K1", mode: "stock", priceCent: 1500, deliveredAt: 9000 });
  expect(stockCount("501", "")).toBe(2);
  expect(notices.join()).toContain("库存");
  await handleOrder("xianyu:me", anOrder("o-501", "501"), deps);
  expect(sent.length).toBe(1);
});

test("可重复发：发存好的内容；不在中介里的商品、不用发货的订单不管", async () => {
  listingFor("502", [sku("", "transfer")]);
  setSkuMode("502", "", "reusable", "https://pan.baidu.com/s/abc 提取码 1234");
  const { deps, sent } = fakeDeps();
  await handleOrder("xianyu:me", anOrder("o-502", "502"), deps);
  expect(sent[0].text).toBe("https://pan.baidu.com/s/abc 提取码 1234");
  await handleOrder("xianyu:me", anOrder("o-x", "不是中介的商品"), deps);
  await handleOrder("xianyu:me", anOrder("o-502b", "502", { needsShipping: false }), deps);
  expect(sent.length).toBe(1);
  expect(storedOrder("o-x")).toBeNull();
});

test("库存不够一整单：不发半单，整单进转单排队；码一个不少", async () => {
  listingFor("503", [sku("", "stock")]);
  addCodes("503", "", ["only"]);
  const { deps, sent } = fakeDeps();
  await handleOrder("xianyu:me", anOrder("o-503", "503", { buyNum: 2 }), deps);
  expect(sent).toEqual([]);
  expect(storedOrder("o-503")).toMatchObject({ state: "queued", mode: "transfer", quantity: 2 });
  expect(stockCount("503", "")).toBe(1);
});

test("发不出去 / 对不上档：记成要你处理并通知，不发货", async () => {
  listingFor("504", [sku("月卡", "reusable", "x"), sku("年卡", "reusable", "y")]);
  const unknown = fakeDeps("AI办公提效工具");
  await handleOrder("xianyu:me", anOrder("o-504", "504"), unknown.deps);
  expect(storedOrder("o-504")).toMatchObject({ state: "needs_you", reason: "这一单没对上是哪一档规格" });
  expect(unknown.consigned).toEqual([]);
  expect(unknown.notices.length).toBe(1);
  const failing = fakeDeps("年卡", false);
  await handleOrder("xianyu:me", anOrder("o-505", "504"), failing.deps);
  expect(storedOrder("o-505")).toMatchObject({ state: "needs_you", skuKey: "年卡" });
  expect(storedOrder("o-505")!.reason).toContain("页面没反应");
  expect(failing.consigned).toEqual([]);
});

// —— 转单 ——

import { nextTransfer, pickDelivery, sameDelivery } from "../src/shared/broker";
import { advanceTransfers, markPaid } from "../src/main/platforms/xianyu/broker";
import { upsertOrder, orders as storedOrders } from "../src/main/platforms/xianyu/brokerStore";
import type { BrokerOrder } from "../src/shared/broker";

const transferOrder = (orderId: string, myItemId: string, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  orderId, accountId: "xianyu:t", myItemId, skuKey: "", quantity: 1, mode: "transfer", state: "queued", reason: null, delivered: null,
  priceCent: 1500, costCent: 0, createdAt: 100, paidAt: null, deliveredAt: null, buyerId: "555", baseline: null, stalledAt: null, ...extra,
});

test("转单排队：同一原卖家有单在等付款 / 等发货时，下一单不出来；交付后最早的那单出来；别的原卖家不受影响", () => {
  const sellerOf = (myItemId: string) => (myItemId === "B" ? "seller-2" : "seller-1");
  const list = [
    transferOrder("o1", "A", { state: "paid", createdAt: 1 }),
    transferOrder("o3", "A", { createdAt: 3 }),
    transferOrder("o2", "A", { createdAt: 2 }),
    transferOrder("o4", "B", { createdAt: 4 }),
  ];
  expect(nextTransfer(list, sellerOf)).toEqual(["o4"]);
  list[0] = { ...list[0], state: "delivered" };
  expect(nextTransfer(list, sellerOf)).toEqual(["o2", "o4"]);
});

const line = (dir: "in" | "out", text: string, extra: { card?: boolean; system?: boolean } = {}) => ({ dir, text, card: false, system: false, ...extra });

test("认原卖家发来的货：基线之后对方的第一条；文字就转，卡片 / 系统消息不猜；我方的话跳过；没有新消息是 null", () => {
  const before = [line("in", "[卡片]", { card: true, system: true }), line("out", "在吗")];
  const keys = (list: ReturnType<typeof line>[]) => list.map((l) => `${l.card ? "card" : l.system ? "sys" : l.dir}:${l.text}`);
  expect(pickDelivery(keys(before), before)).toBeNull();
  expect(pickDelivery(keys(before), [...before, line("out", "我付好了"), line("in", "激活码：ABCD-1234")])).toEqual({ kind: "text", text: "激活码：ABCD-1234" });
  expect(pickDelivery(keys(before), [...before, line("in", "[卡片]", { card: true, system: true })])).toMatchObject({ kind: "ask" });
  // 订单状态这类系统行跳过（复查后改的：几乎每单付款都会冒一条），卡片 / 图片照样不猜
  expect(pickDelivery(keys(before), [...before, line("in", "买家已付款", { system: true }), line("in", "码：X")])).toEqual({ kind: "text", text: "码：X" });
  expect(sameDelivery(" a\n", "a")).toBe(true);
  expect(sameDelivery("a", "b")).toBe(false);
});

function transferDeps(script: { lines: ReturnType<typeof line>[][] }) {
  const base = fakeDeps();
  const opened: string[] = [];
  let call = 0;
  let at = { itemId: "", peerId: "" };
  const deps = {
    ...base.deps,
    openChat: async (accountId: string, itemId: string, peerId: string) => {
      opened.push(`${accountId}|${itemId}|${peerId}`);
      at = { itemId, peerId };
      return { ok: true as const, session: `店#${itemId}` };
    },
    lines: async () => ({ key: `原店#${at.itemId}`, peerId: at.peerId, lines: script.lines[Math.min(call++, script.lines.length - 1)] }),
    buyerAccount: () => "xianyu:buyer",
    settleMs: 0,
    relayBusy: () => false,
  };
  return { ...base, deps, opened };
}

test("转单走一遍：排到了 → 在买货号上打开原卖家会话记基线 → 提醒去付款；付了 → 原卖家发码 → 转给买家、发货、交付", async () => {
  saveListing({ myItemId: "601", accountId: "xianyu:t", sourceItemId: "src601", sourceSellerId: "s601", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "601", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  upsertOrder(transferOrder("t1", "601"));
  const greeting = [line("in", "[卡片]", { card: true, system: true })];
  // 第一轮：打开、等欢迎语、记基线（读两次）；付款后第二轮：还没货；第三轮：货到了
  const run = transferDeps({ lines: [greeting, greeting, greeting, [...greeting, line("in", "码：ZZ-9")]] });
  await advanceTransfers("xianyu:t", run.deps);
  expect(new Set(run.opened)).toEqual(new Set(["xianyu:buyer|src601|s601"]));
  expect(storedOrder("t1")).toMatchObject({ state: "waiting_payment" });
  expect(run.notices.join()).toContain("去付款");
  markPaid("t1", 5000);
  await advanceTransfers("xianyu:t", run.deps);           // 还没发货
  expect(run.sent).toEqual([]);
  await advanceTransfers("xianyu:t", run.deps);           // 原卖家发了
  expect(run.sent).toEqual([{ target: { itemId: "601", peerId: "555" }, text: "码：ZZ-9" }]);
  expect(run.consigned).toEqual(["t1"]);
  expect(storedOrder("t1")).toMatchObject({ state: "delivered", delivered: "码：ZZ-9", paidAt: 5000 });
});

test("付款后 15 分钟没货：通知你、给买家回一次「在处理，稍等」，不重复", async () => {
  saveListing({ myItemId: "602", accountId: "xianyu:t2", sourceItemId: "src602", sourceSellerId: "s602", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "602", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  upsertOrder(transferOrder("t2", "602", { accountId: "xianyu:t2", state: "paid", paidAt: 1000, baseline: "[]" }));
  const run = transferDeps({ lines: [[]] });
  run.deps.now = () => 1000 + 16 * 60_000;
  await advanceTransfers("xianyu:t2", run.deps);
  await advanceTransfers("xianyu:t2", run.deps);
  expect(run.sent).toEqual([{ target: { itemId: "602", peerId: "555" }, text: "在处理，稍等" }]);
  expect(run.notices.filter((n) => n.includes("15 分钟")).length).toBe(1);
  expect(storedOrders("xianyu:t2")[0].state).toBe("paid");
});

// —— 转问原卖家 ——

import { appendSourceQa } from "../src/shared/broker";
import { answerRelay, enqueueRelay, expiredRelays, markRelaySent, markRelayTimedOut, relayHead } from "../src/main/platforms/xianyu/brokerStore";
import { onSourceMessage, relayQuestion, sweepRelays, type RelayDeps } from "../src/main/platforms/xianyu/broker";

test("转问队列：同一原卖家一次只有一个在等；回复配给队首；超时的只算发出 30 分钟还没回的", () => {
  const a = enqueueRelay({ accountId: "xianyu:r", sellerId: "S1", buyerSession: "甲#1", buyerPeer: "p1", myItemId: "701", text: "能开发票吗" }, 1000);
  enqueueRelay({ accountId: "xianyu:r", sellerId: "S1", buyerSession: "乙#1", buyerPeer: "p2", myItemId: "701", text: "支持 Mac 吗" }, 1001);
  expect(relayHead("S1")!.id).toBe(a);
  expect(answerRelay("S1", "可以", 2000)).toBeNull();      // 还没发出去，不算回复
  markRelaySent(a, 1500);
  // expiredRelays 是全局的，测试共用一个库：只看 S1 的
  expect(expiredRelays(1500 + 29 * 60_000).filter((r) => r.sellerId === "S1")).toEqual([]);
  expect(expiredRelays(1500 + 31 * 60_000).filter((r) => r.sellerId === "S1").map((r) => r.id)).toEqual([a]);
  expect(answerRelay("S1", "可以开", 3000)).toMatchObject({ id: a, text: "能开发票吗", reply: "可以开", buyerPeer: "p1" });
  expect(relayHead("S1")!.text).toBe("支持 Mac 吗");
});

test("原卖家过了 30 分钟才回：24 小时内照样配给超时的那条；有正在等的先配正在等的；超过 24 小时不配", () => {
  const H = 3_600_000;
  const late = enqueueRelay({ accountId: "xianyu:r", sellerId: "S9", buyerSession: "甲#1", buyerPeer: "p1", myItemId: "701", text: "支持手机吗" }, 1000);
  markRelaySent(late, 1000);
  markRelayTimedOut(late, 1000 + 31 * 60_000);
  expect(answerRelay("S9", "不支持", 1000 + 8 * H)).toMatchObject({ id: late, text: "支持手机吗", reply: "不支持", buyerPeer: "p1" });
  expect(answerRelay("S9", "还有别的吗", 1000 + 9 * H)).toBeNull();      // 已经配过了

  const old = enqueueRelay({ accountId: "xianyu:r", sellerId: "S9", buyerSession: "乙#1", buyerPeer: "p2", myItemId: "701", text: "能开发票吗" }, 2000);
  markRelaySent(old, 2000);
  markRelayTimedOut(old, 2000 + 31 * 60_000);
  const live = enqueueRelay({ accountId: "xianyu:r", sellerId: "S9", buyerSession: "丙#1", buyerPeer: "p3", myItemId: "701", text: "多久发货" }, 3000);
  markRelaySent(live, 3000);
  expect(answerRelay("S9", "马上", 4000)!.id).toBe(live);
  expect(answerRelay("S9", "可以开", 2000 + 25 * H)).toBeNull();
});

test("问过原卖家的写进商品资料：第一次加小标题，之后只追加一行", () => {
  const once = appendSourceQa("卖的是：X", "能开发票吗", "可以开");
  expect(once).toBe("卖的是：X\n\n问过原卖家的：\n- 买家：能开发票吗　我：可以开");
  expect(appendSourceQa(once, "支持 Mac 吗", "支持")).toBe(`${once}\n- 买家：支持 Mac 吗　我：支持`);
});

function relayDeps() {
  const sent: { account: string; target: { itemId: string; peerId: string }; text: string }[] = [];
  const notices: string[] = [];
  const qa: string[] = [];
  const deps: RelayDeps = {
    send: async (target, text, accountId) => { sent.push({ account: accountId, target, text }); return { ok: true }; },
    notify: (_title, body) => { notices.push(body); },
    now: () => 50_000,
    buyerAccount: () => "xianyu:rb",
    rewrite: async (_question, answer) => `${answer}哈`,
    saveQa: (myItemId, question, answer) => { qa.push(`${myItemId}|${question}|${answer}`); },
    transferActive: () => false,
  };
  return { deps, sent, notices, qa };
}

test("转问走一遍：问题原样发给原卖家 → 原卖家回了 → 用你的口吻转给买家、记进资料 → 下一个问题发出去", async () => {
  saveListing({ myItemId: "702", accountId: "xianyu:r2", sourceItemId: "src702", sourceSellerId: "S2", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "702", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  const run = relayDeps();
  expect(await relayQuestion("xianyu:r2", { session: "甲#702", itemId: "702", peerId: "pa" }, "能开发票吗", run.deps)).toBe(true);
  expect(await relayQuestion("xianyu:r2", { session: "乙#702", itemId: "702", peerId: "pb" }, "支持 Mac 吗", run.deps)).toBe(true);
  expect(run.sent).toEqual([{ account: "xianyu:rb", target: { itemId: "src702", peerId: "S2" }, text: "能开发票吗" }]);
  await onSourceMessage("xianyu:rb", { direction: "in", text: "可以开的", itemId: "src702", peerId: "S2" }, run.deps);
  expect(run.sent.slice(1)).toEqual([
    { account: "xianyu:r2", target: { itemId: "702", peerId: "pa" }, text: "可以开的哈" },
    { account: "xianyu:rb", target: { itemId: "src702", peerId: "S2" }, text: "支持 Mac 吗" },
  ]);
  expect(run.qa).toEqual(["702|能开发票吗|可以开的"]);
});

test("你在买家那边亲自回过了：原卖家的回答不再转给买家，照样记进资料、下一个问题照发", async () => {
  saveListing({ myItemId: "706", accountId: "xianyu:r6", sourceItemId: "src706", sourceSellerId: "S6", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "706", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  const run = relayDeps();
  const asked: string[] = [];
  run.deps.repliedByHand = (accountId, session, since) => { asked.push(`${accountId}|${session}|${since}`); return true; };
  await relayQuestion("xianyu:r6", { session: "甲#706", itemId: "706", peerId: "pa" }, "支持手机吗", run.deps);
  await onSourceMessage("xianyu:rb", { direction: "in", text: "不支持", itemId: "src706", peerId: "S6" }, run.deps);
  expect(asked).toEqual(["xianyu:r6|甲#706|50000"]);
  expect(run.sent.filter((s) => s.target.peerId === "pa")).toEqual([]);
  expect(run.qa).toEqual(["706|支持手机吗|不支持"]);
});

test("不转问：没有对应原商品的、全是有货的档；原卖家那边正在转单时，他的话算发货不算回复", async () => {
  saveListing({ myItemId: "703", accountId: "xianyu:r3", sourceItemId: "src703", sourceSellerId: "S3", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "703", skuKey: "", sourceSkuKey: "", mode: "reusable", content: "x" }]);
  const run = relayDeps();
  expect(await relayQuestion("xianyu:r3", { session: "甲#703", itemId: "703", peerId: "pa" }, "问题", run.deps)).toBe(false);
  expect(await relayQuestion("xianyu:r3", { session: "甲#999", itemId: "999", peerId: "pa" }, "问题", run.deps)).toBe(false);
  saveListing({ myItemId: "704", accountId: "xianyu:r4", sourceItemId: "src704", sourceSellerId: "S4", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "704", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  await relayQuestion("xianyu:r4", { session: "甲#704", itemId: "704", peerId: "pa" }, "问题", run.deps);
  run.deps.transferActive = () => true;
  await onSourceMessage("xianyu:rb", { direction: "in", text: "码：1", itemId: "src704", peerId: "S4" }, run.deps);
  expect(run.sent.filter((s) => s.target.peerId === "pa")).toEqual([]);
});

test("转问超时：通知你一次，这个问题算结束，下一个发出去", async () => {
  saveListing({ myItemId: "705", accountId: "xianyu:r5", sourceItemId: "src705", sourceSellerId: "S5", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "705", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  const run = relayDeps();
  await relayQuestion("xianyu:r5", { session: "甲#705", itemId: "705", peerId: "pa" }, "一", run.deps);
  await relayQuestion("xianyu:r5", { session: "乙#705", itemId: "705", peerId: "pb" }, "二", run.deps);
  run.deps.now = () => 50_000 + 31 * 60_000;
  await sweepRelays(run.deps);
  await sweepRelays(run.deps);
  // 测试共用一个库，前面测试留下的转问也会在这一扫里超时；只看这个原卖家的
  expect(run.notices.filter((n) => n.includes("30 分钟") && n.includes("「一」")).length).toBe(1);
  expect(run.sent.filter((s) => s.target.peerId === "S5").map((s) => s.text)).toEqual(["一", "二"]);
});

// —— 待办 ——

import { brokerTodos } from "../src/shared/broker";

test("待办：去付款、要你处理、发来的东西要分类（两次一样会提示）、库存快没了、转问超时；按时间排", () => {
  const listingRow = (myItemId: string, skus: { skuKey: string; mode: "transfer" | "reusable" | "stock"; stock: number }[]) => ({
    listing: { myItemId, accountId: "a", sourceItemId: "s", sourceSellerId: "S", sourceSeller: "原店", createdAt: 1 },
    skus: skus.map((sku) => ({ myItemId, sourceSkuKey: sku.skuKey, content: null, ...sku })),
  });
  const list = [listingRow("801", [{ skuKey: "月卡", mode: "transfer", stock: 0 }]), listingRow("802", [{ skuKey: "", mode: "stock", stock: 1 }])];
  const todos = brokerTodos([
    transferOrder("p1", "801", { skuKey: "月卡", state: "waiting_payment", createdAt: 10, quantity: 2 }),
    transferOrder("n1", "801", { state: "needs_you", reason: "原卖家发来的是一张卡片", createdAt: 20 }),
    transferOrder("d1", "801", { skuKey: "月卡", state: "delivered", delivered: "https://pan/x", createdAt: 30, deliveredAt: 31 }),
    transferOrder("d2", "801", { skuKey: "月卡", state: "delivered", delivered: "https://pan/x ", createdAt: 40, deliveredAt: 41 }),
    transferOrder("d0", "801", { skuKey: "月卡", state: "delivered", delivered: "old", createdAt: 5, deliveredAt: 6, reason: "已分类" }),
  ], list, [{ text: "能开发票吗", timedOutAt: 50 }]);
  expect(todos.map((t) => [t.kind, t.orderId ?? t.myItemId ?? ""])).toEqual([
    ["relay_timeout", ""], ["classify", "d2"], ["needs_you", "n1"], ["pay", "p1"], ["low_stock", "802"],
  ]);
  expect(todos.find((t) => t.kind === "pay")!.text).toContain("原店");
  expect(todos.find((t) => t.kind === "pay")!.text).toContain("2 件");
  expect(todos.find((t) => t.kind === "classify")!.text).toContain("两次一样");
});

// —— 给手机工作台的只读接口 ——

import { brokerPublicView } from "../src/main/platforms/xianyu/brokerActions";
import { brokerRoute } from "../src/main/mcp/server";

test("只读接口：订单里不带发出去的码原文，只说有没有、多长；带待办", () => {
  saveListing({ myItemId: "901p", accountId: "xianyu:pub", sourceItemId: "s", sourceSellerId: "S9", sourceSeller: "原店", createdAt: 1 },
    [{ myItemId: "901p", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  upsertOrder(transferOrder("pub1", "901p", { accountId: "xianyu:pub", state: "delivered", delivered: "SECRET-CODE", deliveredAt: 2 }));
  upsertOrder(transferOrder("pub2", "901p", { accountId: "xianyu:pub", state: "waiting_payment" }));
  const view = brokerPublicView("xianyu:pub");
  const delivered = view.orders.find((o) => o.orderId === "pub1")!;
  expect(JSON.stringify(view)).not.toContain("SECRET-CODE");
  expect(delivered).toMatchObject({ hasDelivered: true, deliveredLength: 11 });
  expect(view.todos.map((t) => t.kind)).toContain("pay");
});

test("只读接口的路由：GET /xianyu/broker?accountId=；没令牌 401，没账号 400，别的方法 405，别的路径不归它管", () => {
  expect(brokerRoute("GET", "/xianyu/broker?accountId=xianyu:pub", false)).toMatchObject({ status: 401 });
  expect(brokerRoute("GET", "/xianyu/broker", true)).toMatchObject({ status: 400 });
  expect(brokerRoute("POST", "/xianyu/broker?accountId=xianyu:pub", true)).toMatchObject({ status: 405 });
  expect(brokerRoute("GET", "/mcp", true)).toBeNull();
  const ok = brokerRoute("GET", "/xianyu/broker?accountId=xianyu%3Apub", true)!;
  expect(ok.status).toBe(200);
  expect(JSON.stringify(ok.body)).not.toContain("SECRET-CODE");
});
