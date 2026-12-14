import { ports } from "../ports";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/// 本地库：账号、检测记录、逐日指标、MCP 调用记录、KV 配置。改表只加新迁移，不改已有迁移。
const MIGRATIONS: Array<[string, string]> = [
  ["v1", `
    CREATE TABLE account (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      uid TEXT NOT NULL,
      nickname TEXT NOT NULL,
      handle TEXT,
      avatarUrl TEXT,
      partition TEXT NOT NULL,
      extra TEXT NOT NULL DEFAULT '{}',
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE session_check (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      checkedAt INTEGER NOT NULL,
      result TEXT NOT NULL,
      method TEXT NOT NULL,
      detail TEXT NOT NULL,
      durationMs INTEGER NOT NULL,
      trigger TEXT NOT NULL
    );
    CREATE INDEX session_check_account ON session_check(accountId, checkedAt DESC);
    CREATE TABLE account_metric (
      accountId TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      metric TEXT NOT NULL,
      value REAL NOT NULL,
      PRIMARY KEY (accountId, day, metric)
    );
    CREATE TABLE mcp_call_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      client TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      tool TEXT NOT NULL,
      accountId TEXT,
      ok INTEGER NOT NULL,
      durationMs INTEGER NOT NULL,
      note TEXT
    );
    CREATE INDEX mcp_call_log_at ON mcp_call_log(at DESC);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `],
  // 闲鱼客服的回复记录（platforms/xianyu/replyLog.ts）
  ["v2", `
    CREATE TABLE xianyu_reply_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      accountId TEXT NOT NULL,
      session TEXT NOT NULL,
      buyer TEXT NOT NULL,
      itemId TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      note TEXT
    );
    CREATE INDEX xianyu_reply_log_account ON xianyu_reply_log(accountId, at DESC);
  `],
  // 闲鱼中介（platforms/xianyu/brokerStore.ts）：fork 来的商品对应哪个原商品、每档规格的货源方式、库存码、订单、转问队列
  ["v3", `
    CREATE TABLE broker_listing (
      myItemId TEXT PRIMARY KEY,
      accountId TEXT NOT NULL,
      sourceItemId TEXT NOT NULL,
      sourceSellerId TEXT NOT NULL,
      sourceSeller TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );
    CREATE TABLE broker_sku (
      myItemId TEXT NOT NULL,
      skuKey TEXT NOT NULL,
      sourceSkuKey TEXT NOT NULL,
      mode TEXT NOT NULL,
      content TEXT,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (myItemId, skuKey)
    );
    CREATE TABLE broker_code (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      myItemId TEXT NOT NULL,
      skuKey TEXT NOT NULL,
      code TEXT NOT NULL,
      orderId TEXT,
      usedAt INTEGER,
      UNIQUE (myItemId, skuKey, code)
    );
    CREATE TABLE broker_order (
      orderId TEXT PRIMARY KEY,
      accountId TEXT NOT NULL,
      myItemId TEXT NOT NULL,
      skuKey TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      mode TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT,
      delivered TEXT,
      priceCent INTEGER NOT NULL,
      costCent INTEGER NOT NULL,
      createdAt INTEGER NOT NULL,
      paidAt INTEGER,
      deliveredAt INTEGER
    );
    CREATE INDEX broker_order_account ON broker_order(accountId, createdAt DESC);
    CREATE TABLE broker_relay (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId TEXT NOT NULL,
      sellerId TEXT NOT NULL,
      buyerSession TEXT NOT NULL,
      myItemId TEXT NOT NULL,
      text TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      sentAt INTEGER,
      reply TEXT,
      answeredAt INTEGER
    );
  `],
  // 中介转单：给买家发货要买家 ID；认原卖家发货要「付款前会话里有什么」的基线；超时只提醒一次
  ["v4", `
    ALTER TABLE broker_order ADD COLUMN buyerId TEXT NOT NULL DEFAULT '';
    ALTER TABLE broker_order ADD COLUMN baseline TEXT;
    ALTER TABLE broker_order ADD COLUMN stalledAt INTEGER;
  `],
  // 转问原卖家：回复要转给哪个买家（他的用户 ID）；超时算结束
  ["v5", `
    ALTER TABLE broker_relay ADD COLUMN buyerPeer TEXT NOT NULL DEFAULT '';
    ALTER TABLE broker_relay ADD COLUMN timedOutAt INTEGER;
  `],
];

let db: DatabaseSync | null = null;

export const dbPath = () => join(ports().system.userDataPath(), "shushu.sqlite");

export function database(): DatabaseSync {
  if (db) return db;
  mkdirSync(ports().system.userDataPath(), { recursive: true });
  db = openDatabase(dbPath());
  return db;
}

export function openDatabase(path: string): DatabaseSync {
  const handle = new DatabaseSync(path);
  handle.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  handle.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  const done = new Set(
    (handle.prepare("SELECT name FROM migrations").all() as Array<{ name: string }>).map((row) => row.name),
  );
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    handle.exec("BEGIN");
    try {
      handle.exec(sql);
      handle.prepare("INSERT INTO migrations (name, at) VALUES (?, ?)").run(name, Date.now());
      handle.exec("COMMIT");
    } catch (error) {
      handle.exec("ROLLBACK");
      throw error;
    }
  }
  return handle;
}

export function kvGet<T>(key: string): T | null {
  const row = database().prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export function kvSet(key: string, value: unknown): void {
  database().prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}

export function kvDelete(key: string): void {
  database().prepare("DELETE FROM kv WHERE key = ?").run(key);
}
