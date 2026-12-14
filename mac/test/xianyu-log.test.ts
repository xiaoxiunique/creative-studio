import { expect, test } from "bun:test";
import { listXianyuLog, recordXianyuLog, xianyuDayStats } from "../src/main/platforms/xianyu/replyLog";

const SESSION_A = "j***o 闲鱼号#1088617066010";
const SESSION_B = "小王 闲鱼号";

test("记下的回复记录存在库里，新的在前；买家和商品从会话键里拆出来", () => {
  const acc = "xianyu:log-1";
  recordXianyuLog({ accountId: acc, session: SESSION_A, kind: "buyer", text: "多少钱", at: 1000 });
  recordXianyuLog({ accountId: acc, session: SESSION_A, kind: "bp", text: "29.9 和 199 两个版本", at: 2000 });
  const rows = listXianyuLog(acc);
  expect(rows.map((row) => row.kind)).toEqual(["bp", "buyer"]);
  expect(rows[0]).toMatchObject({ buyer: "j***o", itemId: "1088617066010", text: "29.9 和 199 两个版本", at: 2000 });
  expect(listXianyuLog("xianyu:别的号")).toEqual([]);
});

test("按买家、按种类筛，before 往前翻页", () => {
  const acc = "xianyu:log-2";
  for (let i = 0; i < 5; i++) recordXianyuLog({ accountId: acc, session: SESSION_A, kind: "buyer", text: `A${i}`, at: 100 + i });
  recordXianyuLog({ accountId: acc, session: SESSION_B, kind: "ask", text: "能开发票吗", at: 200 });
  recordXianyuLog({ accountId: acc, session: SESSION_B, kind: "failed", text: "稍等", note: "找不到输入框", at: 201 });
  expect(listXianyuLog(acc, { session: SESSION_B }).map((row) => row.text)).toEqual(["稍等", "能开发票吗"]);
  expect(listXianyuLog(acc, { kinds: ["ask"] }).map((row) => row.buyer)).toEqual(["小王"]);
  expect(listXianyuLog(acc, { kinds: ["failed"] })[0].note).toBe("找不到输入框");
  const page = listXianyuLog(acc, { limit: 3 });
  expect(page.map((row) => row.text)).toEqual(["稍等", "能开发票吗", "A4"]);
  expect(listXianyuLog(acc, { limit: 3, before: page[2].id }).map((row) => row.text)).toEqual(["A3", "A2", "A1"]);
});

test("某天的统计：收到、自动回复（规则 + bp + 稍等）、交给你、你亲自回、没发出去", () => {
  const acc = "xianyu:log-3";
  const day = new Date(2026, 11, 11).getTime();
  const rows: Array<[string, number]> = [
    ["buyer", day - 1], // 前一天，不算
    ["buyer", day + 1], ["buyer", day + 2], ["system", day + 3],
    ["rule", day + 4], ["bp", day + 5], ["stall", day + 6],
    ["ask", day + 7], ["manual", day + 8], ["failed", day + 9], ["silent", day + 10],
  ];
  for (const [kind, at] of rows) recordXianyuLog({ accountId: acc, session: SESSION_A, kind: kind as never, text: "x", at });
  expect(xianyuDayStats(acc, day)).toEqual({ received: 3, replied: 3, asked: 1, manual: 1, failed: 1 });
});
