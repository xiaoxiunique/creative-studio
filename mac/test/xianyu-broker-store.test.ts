import { expect, test } from "bun:test";
import { dbPath, openDatabase } from "../src/main/db";
import {
  addCodes, listing, listings, order, orders, saveListing, setSkuMode, stockCount, takeCodes, upsertOrder,
} from "../src/main/platforms/xianyu/brokerStore";
import type { BrokerOrder } from "../src/shared/broker";

const base = (myItemId: string) => ({
  myItemId, accountId: "xianyu:me", sourceItemId: "1072620967365", sourceSellerId: "2266243394", sourceSeller: "我这里有好剧", createdAt: 1000,
});

test("存对应关系和每档规格，读回来一样；按账号列出", () => {
  saveListing(base("901"), [
    { myItemId: "901", skuKey: "月卡", sourceSkuKey: "月卡", mode: "transfer", content: null },
    { myItemId: "901", skuKey: "年卡", sourceSkuKey: "年卡 本地", mode: "transfer", content: null },
  ]);
  const got = listing("901")!;
  expect(got.listing.sourceSeller).toBe("我这里有好剧");
  expect(got.skus.map((sku) => [sku.skuKey, sku.sourceSkuKey, sku.mode])).toEqual([["月卡", "月卡", "transfer"], ["年卡", "年卡 本地", "transfer"]]);
  expect(listings("xianyu:me").map((row) => row.listing.myItemId)).toContain("901");
  expect(listing("没有")).toBeNull();
});

test("改货源方式：可重复发带内容", () => {
  saveListing(base("902"), [{ myItemId: "902", skuKey: "", sourceSkuKey: "", mode: "transfer", content: null }]);
  setSkuMode("902", "", "reusable", "https://pan.baidu.com/s/x 提取码 1234");
  expect(listing("902")!.skus[0]).toMatchObject({ mode: "reusable", content: "https://pan.baidu.com/s/x 提取码 1234" });
});

test("库存码：去重去空行；够数才取，取了就划掉；不够返回 null 且库存不动", () => {
  saveListing(base("903"), [{ myItemId: "903", skuKey: "", sourceSkuKey: "", mode: "stock", content: null }]);
  expect(addCodes("903", "", ["A", "A", " ", "B", " C "])).toBe(3);
  expect(addCodes("903", "", ["A"])).toBe(0);
  expect(takeCodes("903", "", 2, "o1")).toEqual(["A", "B"]);
  expect(stockCount("903", "")).toBe(1);
  expect(takeCodes("903", "", 2, "o2")).toBeNull();
  expect(stockCount("903", "")).toBe(1);
});

const anOrder = (orderId: string, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  orderId, accountId: "xianyu:me", myItemId: "901", skuKey: "月卡", quantity: 1, mode: "transfer", state: "queued",
  reason: null, delivered: null, priceCent: 1500, costCent: 1000, createdAt: 2000, paidAt: null, deliveredAt: null,
  buyerId: "555", baseline: null, stalledAt: null, ...extra,
});

test("订单存了能读回，更新覆盖；按账号新的在前", () => {
  upsertOrder(anOrder("3317230596121009595"));
  upsertOrder(anOrder("3317230596121009595", { state: "paid", paidAt: 3000 }));
  upsertOrder(anOrder("3317230596121009600", { createdAt: 5000 }));
  expect(order("3317230596121009595")).toMatchObject({ state: "paid", paidAt: 3000, priceCent: 1500 });
  expect(orders("xianyu:me").map((row) => row.orderId).slice(0, 2)).toEqual(["3317230596121009600", "3317230596121009595"]);
});

test("重开数据库（薯薯重启）：对应关系、用掉的码、订单都还在", () => {
  const fresh = openDatabase(dbPath());
  const count = (sql: string) => Number((fresh.prepare(sql).get() as { n: number }).n);
  expect(count("SELECT COUNT(*) AS n FROM broker_listing WHERE myItemId = '901'")).toBe(1);
  expect(count("SELECT COUNT(*) AS n FROM broker_code WHERE myItemId = '903' AND orderId = 'o1'")).toBe(2);
  expect(count("SELECT COUNT(*) AS n FROM broker_order WHERE orderId = '3317230596121009595' AND state = 'paid'")).toBe(1);
  expect(count("SELECT COUNT(*) AS n FROM broker_relay WHERE sellerId = '不存在'")).toBe(0);   // 表在（别的测试文件也往里写）
});
