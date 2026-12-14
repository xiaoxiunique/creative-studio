import { expect, test } from "bun:test";
import type { XianyuImEvent, XianyuReplyConfig, XianyuReplyRule } from "../src/shared/types";
import {
  DEFAULT_BP_MODEL, XianyuReplyGuard, defaultXianyuReplyConfig, normalizeXianyuReplyConfig, planXianyuReply,
} from "../src/shared/xianyu-reply";
import { newTailStart } from "../src/shared/xianyu-tail";

const event = (text: string, extra: Partial<XianyuImEvent> = {}): XianyuImEvent => ({
  id: "e1", sessionKey: "s1", direction: "in", text, at: Date.now(), source: "dom", itemId: "1", ...extra,
});
const rule = (value: Partial<XianyuReplyRule>): XianyuReplyRule => ({
  id: "r", matchType: "fallback", content: "回复", enabled: true, ...value,
});
const withBp = (value: Partial<XianyuReplyConfig> = {}, fallback = true): XianyuReplyConfig => {
  const base = defaultXianyuReplyConfig();
  return { ...base, enabled: true, rules: [], ...value, bp: { ...base.bp, enabled: true, fallback, items: { "1": { title: "商品", profile: "资料", specs: [] } } } };
};

// —— 回复计划：规则 / bp / 时段 / 冷却 ——

test("时段外 bp 也不回", () => {
  const c = withBp({ timeStart: "09:00", timeEnd: "18:00" });
  const plan = planXianyuReply(c, event("多少钱"), { now: new Date(2026, 0, 1, 23, 0) });
  expect(plan).toEqual({ replies: [], askBp: false, bpFallback: null });
});

test("兜底规则在冷却中：照样问 bp，只是不再发兜底", () => {
  const c = withBp({ rules: [rule({ id: "fb", content: "稍等" })] });
  const plan = planXianyuReply(c, event("在吗"), { recentRuleIds: new Set(["fb"]) });
  expect(plan.replies).toEqual([]);
  expect(plan.askBp).toBe(true);
  expect(plan.bpFallback).toBeNull();
});

test("首次消息先发 first，不问 bp", () => {
  const c = withBp({ rules: [rule({ id: "first", matchType: "first", content: "第一次" })] });
  const plan = planXianyuReply(c, event("在吗"), { isFirstMessage: true });
  expect(plan.replies.map((m) => m.rule.id)).toEqual(["first"]);
  expect(plan.askBp).toBe(false);
});

test("没命中：先问 bp，兜底规则留到 bp 失败时发", () => {
  const c = withBp({ rules: [rule({ id: "fb", content: "稍等" })] });
  const plan = planXianyuReply(c, event("能便宜点吗"));
  expect(plan.replies).toEqual([]);
  expect(plan.askBp).toBe(true);
  expect(plan.bpFallback?.rule.id).toBe("fb");
});

test("bp 答不上来也不发兜底", () => {
  const c = withBp({ rules: [rule({ id: "fb", content: "稍等" })] }, false);
  const plan = planXianyuReply(c, event("在吗"));
  expect(plan.replies).toEqual([]);
  expect(plan.askBp).toBe(true);
  expect(plan.bpFallback).toBeNull();
});

test("系统消息不问 bp", () => {
  expect(planXianyuReply(withBp(), event("买家已付款", { system: true })).askBp).toBe(false);
});

test("没开 bp 时兜底规则照常发", () => {
  const base = defaultXianyuReplyConfig();
  const c = { ...base, enabled: true, rules: [rule({ id: "fb", content: "稍等" })] };
  const plan = planXianyuReply(c, event("能便宜点吗"));
  expect(plan.replies.map((m) => m.rule.id)).toEqual(["fb"]);
  expect(plan.askBp).toBe(false);
});

// —— 防自问自答、防刷屏 ——

test("刚发出去的话又被当成买家消息：认出是回声", () => {
  const guard = new XianyuReplyGuard();
  guard.noteSent("s1", "你好，我在的", 1000);
  expect(guard.isEcho("s1", " 你好，我在的 ", 5000)).toBe(true);
  expect(guard.isEcho("s2", "你好，我在的", 5000)).toBe(false);
  expect(guard.isEcho("s1", "你好，我在的", 1000 + 11 * 60_000)).toBe(false);
});

test("一个会话 2 分钟内最多自动回 6 条", () => {
  const guard = new XianyuReplyGuard();
  for (let i = 0; i < 6; i++) {
    expect(guard.allowReply("s1", 1000 + i)).toBe(true);
    guard.noteSent("s1", `第 ${i} 条`, 1000 + i);
  }
  expect(guard.allowReply("s1", 2000)).toBe(false);
  expect(guard.allowReply("s2", 2000)).toBe(true);
  expect(guard.allowReply("s1", 1000 + 2 * 60_000 + 10)).toBe(true);
});


// —— 页面消息列表的增量识别 ——

test("末尾追加的才算新消息", () => {
  expect(newTailStart(["in:a", "out:b"], ["in:a", "out:b", "in:c"])).toBe(2);
});

test("往上翻加载更早的消息，不算新消息", () => {
  expect(newTailStart(["in:a", "out:b"], ["in:x", "out:y", "in:a", "out:b"])).toBe(4);
});

test("列表整个重绘（内容没变）不算新消息", () => {
  expect(newTailStart(["in:a", "out:b", "in:c"], ["in:a", "out:b", "in:c"])).toBe(3);
});

test("买家连发两条一样的话，第二条也算新消息", () => {
  expect(newTailStart(["out:b", "in:在吗"], ["out:b", "in:在吗", "in:在吗"])).toBe(2);
});

test("对不上（换了会话或列表全换）就不发任何事件", () => {
  expect(newTailStart(["in:a", "out:b"], ["in:z", "in:w"])).toBe(2);
  expect(newTailStart([], ["in:z"])).toBe(1);
});

test("旧配置（直连 LLM 接口那版）迁过来：开关和模式沿用，模型用 bp 默认的", () => {
  const migrated = normalizeXianyuReplyConfig({
    enabled: true,
    llm: { enabled: true, endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "qwen2.5:7b", token: "x", prompt: "旧提示", fallback: false },
  });
  expect(migrated.bp.enabled).toBe(true);
  expect(migrated.bp.fallback).toBe(false);
  expect(migrated.bp.model).toBe(DEFAULT_BP_MODEL);
  expect(migrated.bp.common).toBe("");
  expect("llm" in migrated).toBe(false);
});

// —— 调闲鱼接口时写回分区的 Cookie ——

import { tokenSetCookies } from "../src/main/platforms/xianyu/client";

test("调接口只把签名 token 写回分区，登录 Cookie 和风控标记不写（会把客服页的登录态弄坏）", () => {
  const lines = [
    "_m_h5_tk=abc_123; Domain=.goofish.com; Path=/",
    "_m_h5_tk_enc=def; Domain=.goofish.com; Path=/",
    "cookie2=; Max-Age=0; Domain=.taobao.com; Path=/",
    "unb=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=.goofish.com",
    "x5sec=xyz; Domain=h5api.m.goofish.com",
    "sgcookie=new; Domain=.taobao.com",
  ];
  expect(tokenSetCookies(lines)).toEqual(lines.slice(0, 2));
});

// —— 卖家亲自回 / bp 答不上来 ——

test("卖家手动回过：这个会话自动回复停 30 分钟，别的会话照常", () => {
  const guard = new XianyuReplyGuard();
  guard.noteManual("s1", 1000);
  expect(guard.isPaused("s1", 1000 + 29 * 60_000)).toBe(true);
  expect(guard.isPaused("s1", 1000 + 31 * 60_000)).toBe(false);
  expect(guard.isPaused("s2", 2000)).toBe(false);
});

test("bp 答不上来时的「稍等」：同一个会话 30 分钟内只发一次", () => {
  const guard = new XianyuReplyGuard();
  expect(guard.takeStall("s1", 1000)).toBe(true);
  expect(guard.takeStall("s1", 5000)).toBe(false);
  expect(guard.takeStall("s2", 5000)).toBe(true);
  expect(guard.takeStall("s1", 1000 + 31 * 60_000)).toBe(true);
});

// —— 中介：会话是买家找我，还是我找原卖家 ——

import { conversationRole, shouldAutoReply } from "../src/shared/broker";

test("会话角色：挂的是中介的原商品 → 我是买家（在找原卖家）；别的商品 → 买家找我；没商品 → 说不准", () => {
  const sources = new Set(["1072620967365"]);
  expect(conversationRole("1088617066010", sources)).toBe("seller");
  expect(conversationRole("1072620967365", sources)).toBe("buyer");
  expect(conversationRole(undefined, sources)).toBe("unknown");
  expect(conversationRole("", sources)).toBe("unknown");
});

test("我是买家的会话（原卖家说的话）不自动回复；卖家会话和说不准的照旧", () => {
  expect(shouldAutoReply("buyer")).toBe(false);
  expect(shouldAutoReply("seller")).toBe(true);
  expect(shouldAutoReply("unknown")).toBe(true);
});

