import { expect, test } from "bun:test";
import type { XianyuImEvent, XianyuReplyConfig, XianyuReplyRule } from "../src/shared/types";
import { buildBpSystem, defaultXianyuReplyConfig, normalizeXianyuReplyConfig, planXianyuReply } from "../src/shared/xianyu-reply";

const event = (text: string, itemId?: string): XianyuImEvent => ({
  id: "e1", sessionKey: "s1", direction: "in", text, at: Date.now(), source: "dom", itemId,
});
const fallback: XianyuReplyRule = { id: "fb", matchType: "fallback", content: "稍等", enabled: true };
const config = (): XianyuReplyConfig => {
  const base = defaultXianyuReplyConfig();
  return {
    ...base, enabled: true, rules: [fallback],
    bp: { ...base.bp, enabled: true, common: "说话很短", items: { "111": { title: "Typeless 管理器", profile: "199 永久，只能电脑用", specs: [] }, "222": { title: "空的", profile: "  ", specs: [] } } },
  };
};

test("写了资料的商品交给 bp", () => {
  expect(planXianyuReply(config(), event("能便宜吗", "111")).askBp).toBe(true);
});

test("没写资料的商品不交给 bp，直接发兜底", () => {
  for (const itemId of ["222", "333", undefined]) {
    const plan = planXianyuReply(config(), event("能便宜吗", itemId));
    expect(plan.askBp).toBe(false);
    expect(plan.replies.map((m) => m.rule.id)).toEqual(["fb"]);
  }
});

test("系统提示 = 卖家口吻规则 + 通用资料 + 这个商品的资料，别的商品的不放", () => {
  const c = config();
  c.bp.items["444"] = { title: "搬小书", profile: "小红书迁移工具", specs: [] };
  const system = buildBpSystem(c.bp, "111");
  expect(system).toContain("[不回复]");
  expect(system).toContain("说话很短");
  expect(system).toContain("Typeless 管理器");
  expect(system).toContain("199 永久，只能电脑用");
  expect(system).not.toContain("小红书迁移工具");
});

test("旧配置（一份资料）迁成通用资料，不丢", () => {
  const migrated = normalizeXianyuReplyConfig({ bp: { enabled: true, model: "go3/x", prompt: "旧的整份资料", fallback: true } });
  expect(migrated.bp.common).toBe("旧的整份资料");
  expect(migrated.bp.items).toEqual({});
  expect("prompt" in migrated.bp).toBe(false);
});

test("商品资料清洗：只认数字商品 ID，限制长度", () => {
  const n = normalizeXianyuReplyConfig({ bp: { items: { "123": { title: "t".repeat(300), profile: "p".repeat(9000) }, "abc": { profile: "x" }, "456": "坏数据" } } });
  expect(Object.keys(n.bp.items)).toEqual(["123"]);
  expect(n.bp.items["123"].title.length).toBe(100);
  expect(n.bp.items["123"].profile.length).toBe(4000);
});

test("规格写进系统提示：每个规格的名称、价格、说明，并提醒先分清规格", () => {
  const c = config();
  c.bp.items["111"].specs = [
    { name: "自己账号版", price: "29.9", note: "用买家自己的 Typeless 账号额度，账号买家提供" },
    { name: "全包版", price: "199", note: "提供独享账号，不限额度" },
  ];
  const system = buildBpSystem(c.bp, "111");
  expect(system).toContain("规格");
  expect(system).toContain("自己账号版：29.9，用买家自己的 Typeless 账号额度，账号买家提供");
  expect(system).toContain("全包版：199，提供独享账号，不限额度");
  expect(system).toContain("先分清");
});

test("只写了规格、没写文字资料，也算写了资料", () => {
  const c = config();
  c.bp.items["222"].specs = [{ name: "单个", price: "10", note: "" }];
  expect(planXianyuReply(c, event("多少钱", "222")).askBp).toBe(true);
});

test("规格清洗：最多 10 个，名称和价格都空的丢掉，限制长度；旧数据没有规格当空", () => {
  const n = normalizeXianyuReplyConfig({ bp: { items: {
    "1": { profile: "p", specs: [{ name: "n".repeat(80), price: "9".repeat(40), note: "x".repeat(600) }, { name: " ", price: "" }, "坏的", ...Array(20).fill({ name: "a", price: "1" })] },
    "2": { profile: "p" },
  } } });
  const specs = n.bp.items["1"].specs;
  expect(specs.length).toBe(10);
  expect(specs[0]).toEqual({ name: "n".repeat(40), price: "9".repeat(20), note: "x".repeat(300) });
  expect(specs.every((spec) => spec.name.trim() || spec.price.trim())).toBe(true);
  expect(n.bp.items["2"].specs).toEqual([]);
});

test("资料里没有的不编也不敷衍「确认一下」：输出 [问卖家] 让卖家来回", () => {
  const system = buildBpSystem(config().bp, "111");
  expect(system).toContain("[问卖家]");
  expect(system).not.toContain("确认一下");
});
