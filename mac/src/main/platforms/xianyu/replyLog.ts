import type { XianyuDayStats, XianyuLogKind, XianyuLogRow } from "@shared/types";
import { database } from "../../db";

/// 闲鱼客服的回复记录：买家说了什么、怎么处理的、回了什么，存本机库（xianyu_reply_log），重启不丢。
/// 状态卡上「今天收到 / 自动回复 / 等你回」也从这里算。

/** 会话键开头是买家昵称（后面跟打码的闲鱼号、#商品 ID） */
export const buyerOf = (session: string) => session.split(/[\s#]/)[0].slice(0, 20) || "买家";
export const itemOf = (session: string) => /#(\d+)$/.exec(session)?.[1] ?? "";

export interface XianyuLogInput {
  accountId: string;
  session: string;
  kind: XianyuLogKind;
  text: string;
  note?: string | null;
  at?: number;
}

export function recordXianyuLog(input: XianyuLogInput): void {
  database()
    .prepare("INSERT INTO xianyu_reply_log (at, accountId, session, buyer, itemId, kind, text, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(input.at ?? Date.now(), input.accountId, input.session, buyerOf(input.session), itemOf(input.session), input.kind, input.text.slice(0, 1000), input.note ?? null);
}

export interface XianyuLogQuery {
  limit?: number;
  /** 只看这个会话 */
  session?: string;
  kinds?: XianyuLogKind[];
  /** 翻页：比这个 id 更早的 */
  before?: number;
}

/** 新的在前 */
export function listXianyuLog(accountId: string, query: XianyuLogQuery = {}): XianyuLogRow[] {
  const where = ["accountId = ?"];
  const args: Array<string | number> = [accountId];
  if (query.session) {
    where.push("session = ?");
    args.push(query.session);
  }
  if (query.kinds?.length) {
    where.push(`kind IN (${query.kinds.map(() => "?").join(", ")})`);
    args.push(...query.kinds);
  }
  if (query.before) {
    where.push("id < ?");
    args.push(query.before);
  }
  const limit = Math.min(Math.max(query.limit ?? 200, 1), 1000);
  return database()
    .prepare(`SELECT * FROM xianyu_reply_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ${limit}`)
    .all(...args) as unknown as XianyuLogRow[];
}

const REPLIED: XianyuLogKind[] = ["rule", "bp", "stall"];

/** dayStart 那天（本地时间 0 点起 24 小时）的计数 */
export function xianyuDayStats(accountId: string, dayStart: number): XianyuDayStats {
  const rows = database()
    .prepare("SELECT kind, COUNT(*) AS n FROM xianyu_reply_log WHERE accountId = ? AND at >= ? AND at < ? GROUP BY kind")
    .all(accountId, dayStart, dayStart + 86_400_000) as Array<{ kind: XianyuLogKind; n: number }>;
  const count = (kinds: XianyuLogKind[]) => rows.filter((row) => kinds.includes(row.kind)).reduce((sum, row) => sum + Number(row.n), 0);
  return {
    received: count(["buyer", "system"]),
    replied: count(REPLIED),
    asked: count(["ask"]),
    manual: count(["manual"]),
    failed: count(["failed"]),
  };
}
