import { ports } from "../../../ports";
import { store } from "../../accounts/store";
import { log } from "../../log";
import { advanceTransfers, handleOrder, onSourceMessage, relayQuestion, sweepRelays, type RelayDeps, type TransferDeps } from "./broker";
import { appendSourceQa } from "@shared/broker";
import { listing, listings, orders as brokerOrders, relayInFlight } from "./brokerStore";
import { askBpOnce } from "./bp";
import { loadXianyuReplyConfig, saveXianyuReplyConfig } from "./replyConfig";
import { listXianyuLog, recordXianyuLog } from "./replyLog";
import { loadBrokerSettings } from "./brokerSettings";

import { consignDummy, orderSpec, soldOrders } from "./client";
import { xianyuIm } from "./im";

/// 中介的定时轮询：每 60 秒看一次有中介商品的闲鱼号的卖出订单。发消息走客服窗口（没开就在后台打开）。

const POLL_MS = 60_000;

const accountOf = (id: string) => {
  const account = store.account(id);
  if (!account) throw new Error(`没有这个账号：${id}`);
  return account;
};

/** 客服窗口没开就在后台打开。都用卖家身份：找原卖家的会话靠「挂的是中介的原商品」认出来，不靠窗口身份
 *  （买货号自己也卖货、开着自动回复时，不能因为被中介先打开就关掉它的自动回复） */
const ensureIm = (accountId: string) => xianyuIm.open(accountId, { show: false });

export const brokerDeps: TransferDeps = {
  orderSpec: (accountId, orderId) => orderSpec(accountOf(accountId), orderId),
  send: async (target, text, accountId) => {
    ensureIm(accountId);
    return await xianyuIm.sendTo(accountId, target, text);
  },
  consign: (orderId, accountId) => consignDummy(accountOf(accountId), orderId),
  notify: (title, body) => ports().system.notify(title, body),
  now: () => Date.now(),
  buyerAccount: (accountId) => loadBrokerSettings(accountId).buyerAccountId ?? accountId,
  openChat: async (accountId, itemId, peerId) => {
    ensureIm(accountId);
    return await xianyuIm.openChat(accountId, itemId, peerId);
  },
  lines: (accountId) => xianyuIm.lines(accountId),
  relayBusy: (sellerId) => relayInFlight(sellerId),
  settleMs: 8000,
};

/** 正在转单（等付款 / 付了等发货）的原卖家 */
function transferActive(sellerId: string): boolean {
  return store.accounts().some((account) => account.platform === "xianyu" && brokerOrders(account.id, 200)
    .some((o) => (o.state === "waiting_payment" || o.state === "paid") && listing(o.myItemId)?.listing.sourceSellerId === sellerId));
}

export const relayDeps: RelayDeps = {
  send: brokerDeps.send,
  notify: brokerDeps.notify,
  now: brokerDeps.now,
  buyerAccount: brokerDeps.buyerAccount,
  rewrite: async (question, answer) => {
    const { bp } = loadXianyuReplyConfig(store.accounts().find((a) => a.platform === "xianyu")?.id ?? "");
    const system = [
      "你是闲鱼卖家，把「原卖家」对买家问题的回答，用你自己的口吻转述给买家：只说事实，不提原卖家，很短，口语。只输出要发给买家的那句话。",
      bp.common.trim() ? `你的说话风格：\n${bp.common.trim()}` : "",
    ].filter(Boolean).join("\n");
    const answerText = await askBpOnce(bp, system, `买家问：${question}\n原卖家答：${answer}`);
    return answerText.ok && answerText.text ? answerText.text : null;
  },
  saveQa: (myItemId, question, answer) => {
    const found = listing(myItemId);
    if (!found) return;
    const config = loadXianyuReplyConfig(found.listing.accountId);
    const item = config.bp.items[myItemId] ?? { title: "", profile: "", specs: [] };
    config.bp.items[myItemId] = { ...item, profile: appendSourceQa(item.profile, question, answer) };
    saveXianyuReplyConfig(found.listing.accountId, config);
    xianyuIm.reloadConfig(found.listing.accountId);
  },
  transferActive,
  log: (accountId, session, kind, text, note) => recordXianyuLog({ accountId, session, kind, text, note }),
  repliedByHand: (accountId, session, since) => listXianyuLog(accountId, { session, kinds: ["manual"], limit: 1 }).some((row) => row.at >= since),
};

let running = false;

async function pollOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const account of store.accounts()) {
      if (account.platform !== "xianyu" || listings(account.id).length === 0) continue;
      try {
        const buyer = brokerDeps.buyerAccount(account.id);
        if (buyer !== account.id) ensureIm(buyer);
        for (const order of await soldOrders(account, 1)) await handleOrder(account.id, order, brokerDeps);
        await advanceTransfers(account.id, brokerDeps);
        await sweepRelays(relayDeps);
      } catch (error) {
        log.error("Broker", `${account.id} 读卖出订单失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    running = false;
  }
}

export function startBrokerPolling(): void {
  xianyuIm.setRelayHandler((accountId, buyer, text) => relayQuestion(accountId, buyer, text, relayDeps));
  xianyuIm.onBuyerSide((accountId, event) => {
    if (event.direction === "in" && !event.card && !event.system && event.peerId && !transferActive(event.peerId)) {
      recordXianyuLog({ accountId, session: event.sessionKey, kind: "relay_reply", text: event.text });
    }
    void onSourceMessage(accountId, event, relayDeps);
  });
  setInterval(() => void pollOnce(), POLL_MS).unref();
  void pollOnce();
}
