import { LATE_REPLY_MS, RELAY_TIMEOUT_MS, type BrokerListing, type BrokerOrder, type BrokerSku, type RelayItem, type SupplyMode } from "@shared/broker";
import { database } from "../../db";

/// 闲鱼中介的存储（迁移 v3）：对应关系、每档货源方式、库存码、订单。全部在本机库里，重启接得上。

export function saveListing(listing: BrokerListing, skus: BrokerSku[]): void {
  const db = database();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT OR REPLACE INTO broker_listing (myItemId, accountId, sourceItemId, sourceSellerId, sourceSeller, createdAt) VALUES (?, ?, ?, ?, ?, ?)")
      .run(listing.myItemId, listing.accountId, listing.sourceItemId, listing.sourceSellerId, listing.sourceSeller, listing.createdAt);
    db.prepare("DELETE FROM broker_sku WHERE myItemId = ?").run(listing.myItemId);
    const insert = db.prepare("INSERT INTO broker_sku (myItemId, skuKey, sourceSkuKey, mode, content, sortOrder) VALUES (?, ?, ?, ?, ?, ?)");
    skus.forEach((sku, index) => insert.run(listing.myItemId, sku.skuKey, sku.sourceSkuKey, sku.mode, sku.content, index));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const skusOf = (myItemId: string) =>
  database().prepare("SELECT myItemId, skuKey, sourceSkuKey, mode, content FROM broker_sku WHERE myItemId = ? ORDER BY sortOrder").all(myItemId) as unknown as BrokerSku[];

export function listing(myItemId: string): { listing: BrokerListing; skus: BrokerSku[] } | null {
  const row = database().prepare("SELECT * FROM broker_listing WHERE myItemId = ?").get(myItemId) as BrokerListing | undefined;
  return row ? { listing: { ...row }, skus: skusOf(myItemId) } : null;
}

export function listings(accountId: string): { listing: BrokerListing; skus: BrokerSku[] }[] {
  const rows = database().prepare("SELECT * FROM broker_listing WHERE accountId = ? ORDER BY createdAt DESC").all(accountId) as unknown as BrokerListing[];
  return rows.map((row) => ({ listing: { ...row }, skus: skusOf(row.myItemId) }));
}

export function setSkuMode(myItemId: string, skuKey: string, mode: SupplyMode, content: string | null = null): void {
  database().prepare("UPDATE broker_sku SET mode = ?, content = ? WHERE myItemId = ? AND skuKey = ?").run(mode, content, myItemId, skuKey);
}

/** 加库存码：去空白、去重（已有的不重复加），返回新加了几个 */
export function addCodes(myItemId: string, skuKey: string, codes: string[]): number {
  const insert = database().prepare("INSERT OR IGNORE INTO broker_code (myItemId, skuKey, code) VALUES (?, ?, ?)");
  let added = 0;
  for (const code of new Set(codes.map((value) => value.trim()).filter(Boolean))) {
    added += Number(insert.run(myItemId, skuKey, code).changes);
  }
  return added;
}

/** 取 n 个没用过的码并记到这一单上；不够 n 个返回 null，库存不动 */
export function takeCodes(myItemId: string, skuKey: string, n: number, orderId: string): string[] | null {
  const db = database();
  db.exec("BEGIN");
  try {
    const rows = db.prepare("SELECT id, code FROM broker_code WHERE myItemId = ? AND skuKey = ? AND orderId IS NULL ORDER BY id LIMIT ?")
      .all(myItemId, skuKey, n) as Array<{ id: number; code: string }>;
    if (rows.length < n) {
      db.exec("ROLLBACK");
      return null;
    }
    const mark = db.prepare("UPDATE broker_code SET orderId = ?, usedAt = ? WHERE id = ?");
    const now = Date.now();
    for (const row of rows) mark.run(orderId, now, row.id);
    db.exec("COMMIT");
    return rows.map((row) => row.code);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function stockCount(myItemId: string, skuKey: string): number {
  const row = database().prepare("SELECT COUNT(*) AS n FROM broker_code WHERE myItemId = ? AND skuKey = ? AND orderId IS NULL").get(myItemId, skuKey) as { n: number };
  return Number(row.n);
}

export function upsertOrder(o: BrokerOrder): void {
  database().prepare(`INSERT OR REPLACE INTO broker_order
    (orderId, accountId, myItemId, skuKey, quantity, mode, state, reason, delivered, priceCent, costCent, createdAt, paidAt, deliveredAt, buyerId, baseline, stalledAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(o.orderId, o.accountId, o.myItemId, o.skuKey, o.quantity, o.mode, o.state, o.reason, o.delivered, o.priceCent, o.costCent, o.createdAt, o.paidAt, o.deliveredAt,
      o.buyerId, o.baseline, o.stalledAt);
}

export function order(orderId: string): BrokerOrder | null {
  const row = database().prepare("SELECT * FROM broker_order WHERE orderId = ?").get(orderId) as BrokerOrder | undefined;
  return row ? { ...row } : null;
}

/** 新的在前 */
export function orders(accountId: string, limit = 200): BrokerOrder[] {
  return (database().prepare("SELECT * FROM broker_order WHERE accountId = ? ORDER BY createdAt DESC LIMIT ?").all(accountId, limit) as unknown as BrokerOrder[])
    .map((row) => ({ ...row }));
}

// —— 转问队列：按原卖家排，一次只有队首在等回复 ——

export function enqueueRelay(input: Pick<RelayItem, "accountId" | "sellerId" | "buyerSession" | "buyerPeer" | "myItemId" | "text">, now: number): number {
  const result = database().prepare("INSERT INTO broker_relay (accountId, sellerId, buyerSession, buyerPeer, myItemId, text, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(input.accountId, input.sellerId, input.buyerSession, input.buyerPeer, input.myItemId, input.text, now);
  return Number(result.lastInsertRowid);
}

/** 这个原卖家还没了结（没回、没超时）的最早一个 */
export function relayHead(sellerId: string): RelayItem | null {
  const row = database().prepare("SELECT * FROM broker_relay WHERE sellerId = ? AND answeredAt IS NULL AND timedOutAt IS NULL ORDER BY id LIMIT 1").get(sellerId) as RelayItem | undefined;
  return row ? { ...row } : null;
}

export function markRelaySent(id: number, now: number): void {
  database().prepare("UPDATE broker_relay SET sentAt = ? WHERE id = ?").run(now, id);
}

/** 原卖家回了：配给已经发出去的队首；队首还没发出去就不算回复。没有在等的，就配 24 小时内超时还没回的最近一条 */
export function answerRelay(sellerId: string, reply: string, now: number): RelayItem | null {
  const head = relayHead(sellerId) ?? lateRelay(sellerId, now);
  if (!head || head.sentAt === null) return null;
  database().prepare("UPDATE broker_relay SET reply = ?, answeredAt = ? WHERE id = ?").run(reply, now, head.id);
  return { ...head, reply, answeredAt: now };
}

function lateRelay(sellerId: string, now: number): RelayItem | null {
  const row = database().prepare(`SELECT * FROM broker_relay WHERE sellerId = ? AND answeredAt IS NULL AND timedOutAt IS NOT NULL AND sentAt >= ?
    ORDER BY id DESC LIMIT 1`).get(sellerId, now - LATE_REPLY_MS) as RelayItem | undefined;
  return row ? { ...row } : null;
}

/** 发出去 30 分钟还没回、也还没算超时的 */
export function expiredRelays(now: number): RelayItem[] {
  return (database().prepare("SELECT * FROM broker_relay WHERE sentAt IS NOT NULL AND answeredAt IS NULL AND timedOutAt IS NULL AND sentAt < ?")
    .all(now - RELAY_TIMEOUT_MS) as unknown as RelayItem[]).map((row) => ({ ...row }));
}

export function markRelayTimedOut(id: number, now: number): void {
  database().prepare("UPDATE broker_relay SET timedOutAt = ? WHERE id = ?").run(now, id);
}

/**
 * 记已经发出去的码（转单收到的一次性内容）：之后绝不会再发。整段、每一行、每行「：」后面的部分都记；
 * 库存里已经有同样的码（之前粘贴过、还没用）就标成用过。
 */
export function recordUsedCode(myItemId: string, skuKey: string, text: string, orderId: string, now: number): void {
  const candidates = new Set<string>([text.trim()]);
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    candidates.add(value);
    const after = value.split(/[:：]/).pop()?.trim();
    if (after) candidates.add(after);
  }
  const db = database();
  const used = db.prepare("UPDATE broker_code SET orderId = ?, usedAt = ? WHERE myItemId = ? AND skuKey = ? AND code = ? AND orderId IS NULL");
  const insert = db.prepare("INSERT OR IGNORE INTO broker_code (myItemId, skuKey, code, orderId, usedAt) VALUES (?, ?, ?, ?, ?)");
  for (const code of candidates) {
    if (!code) continue;
    used.run(orderId, now, myItemId, skuKey, code);
    insert.run(myItemId, skuKey, code, orderId, now);
  }
}

/** 这个原卖家有转问已经发出、在等回复 */
export function relayInFlight(sellerId: string): boolean {
  const head = relayHead(sellerId);
  return Boolean(head && head.sentAt !== null);
}

/** 所有中介商品的原商品 ID：客服里挂着这些商品的会话是「我在找原卖家」 */
export function brokerSourceItemIds(): Set<string> {
  return new Set((database().prepare("SELECT sourceItemId FROM broker_listing").all() as Array<{ sourceItemId: string }>).map((row) => row.sourceItemId));
}

/** 这个号最近超时的转问 */
export function recentTimedOutRelays(accountId: string, since: number): RelayItem[] {
  return (database().prepare("SELECT * FROM broker_relay WHERE accountId = ? AND timedOutAt IS NOT NULL AND timedOutAt >= ? ORDER BY timedOutAt DESC")
    .all(accountId, since) as unknown as RelayItem[]).map((row) => ({ ...row }));
}

/** 有还没发出去的转问队首的原卖家 */
export function sellersWithUnsentRelay(): string[] {
  const rows = database().prepare(`SELECT DISTINCT sellerId FROM broker_relay r WHERE answeredAt IS NULL AND timedOutAt IS NULL AND sentAt IS NULL
    AND id = (SELECT MIN(id) FROM broker_relay x WHERE x.sellerId = r.sellerId AND x.answeredAt IS NULL AND x.timedOutAt IS NULL)`).all() as Array<{ sellerId: string }>;
  return rows.map((row) => row.sellerId);
}
