import { expect, test } from "bun:test";
import type { XianyuImEvent, XianyuReplyConfig, XianyuReplyRule } from "../src/shared/types";
import {
  defaultXianyuReplyConfig, isXianyuReplyWindow, matchXianyuReplies, normalizeXianyuReplyConfig,
} from "../src/shared/xianyu-reply";
import { XIANYU_IM_INJECT } from "../src/main/platforms/xianyu/imInject";

const event = (text: string, extra: Partial<XianyuImEvent> = {}): XianyuImEvent => ({
  id: "e1", sessionKey: "s1", direction: "in", text, at: Date.now(), source: "dom", ...extra,
});

const rule = (value: Partial<XianyuReplyRule>): XianyuReplyRule => ({
  id: "r", matchType: "fallback", content: "回复", enabled: true, ...value,
});

const config = (value: Partial<XianyuReplyConfig> = {}): XianyuReplyConfig => ({
  ...defaultXianyuReplyConfig(), enabled: true, ...value,
});

test("关掉自动回复时不匹配", () => {
  const c = config({ enabled: false, rules: [rule({ content: "兜底" })] });
  expect(matchXianyuReplies(c, event("在吗"))).toEqual([]);
});

test("首次消息走 first 规则", () => {
  const c = config({ rules: [rule({ id: "first", matchType: "first", content: "第一次回复" })] });
  expect(matchXianyuReplies(c, event("你好"), { isFirstMessage: true })[0]?.rule.id).toBe("first");
});

test("非首次消息不走 first 规则，走兜底", () => {
  const c = config({ rules: [rule({ id: "first", matchType: "first", content: "首次" }), rule({ id: "fb", content: "兜底" })] });
  expect(matchXianyuReplies(c, event("多少钱"))[0]?.rule.id).toBe("fb");
});

test("系统消息走 system 规则", () => {
  const c = config({ rules: [rule({ id: "sys", matchType: "system", content: "系统回复" })] });
  expect(matchXianyuReplies(c, event("订单已创建"), { isSystem: true })[0]?.rule.id).toBe("sys");
});

test("没有 first / system 命中时走兜底", () => {
  const c = config({ rules: [rule({ id: "fb", content: "稍等" })] });
  expect(matchXianyuReplies(c, event("多少钱"))[0]?.rule.id).toBe("fb");
});

test("回复时段外不匹配，跨午夜时段可用", () => {
  const day = config({ timeStart: "09:00", timeEnd: "18:00", rules: [rule({ content: "兜底" })] });
  expect(matchXianyuReplies(day, event("在吗"), { now: new Date(2026, 0, 1, 8, 0) })).toEqual([]);
  expect(matchXianyuReplies(day, event("在吗"), { now: new Date(2026, 0, 1, 12, 0) }).length).toBe(1);

  const night = config({ timeStart: "22:00", timeEnd: "02:00", rules: [rule({ content: "兜底" })] });
  expect(matchXianyuReplies(night, event("在吗"), { now: new Date(2026, 0, 1, 23, 0) }).length).toBe(1);
  expect(matchXianyuReplies(night, event("在吗"), { now: new Date(2026, 0, 1, 12, 0) })).toEqual([]);
});

test("同一规则冷却中不重复发", () => {
  const c = config({ rules: [rule({ id: "fb", content: "兜底" })] });
  expect(matchXianyuReplies(c, event("在吗"), { recentRuleIds: new Set(["fb"]) })).toEqual([]);
});

test("normalize 清洗坏数据并限制长度", () => {
  const normalized = normalizeXianyuReplyConfig({
    enabled: true,
    timeStart: "99:99",
    delaySec: 999,
    sameReplyIntervalMs: -1,
    rules: [
      { id: "a", matchType: "fallback", content: "x".repeat(500) },
      { id: "a", matchType: "nope", content: "重复 id" },
    ],
    bp: { model: "go3/deepseek-v4.1-flash", timeoutMs: 999_999 },
  });
  expect(normalized.timeStart).toBe("00:00");
  expect(normalized.delaySec).toBe(30);
  expect(normalized.sameReplyIntervalMs).toBe(0);
  expect(normalized.rules).toHaveLength(2);
  expect(normalized.rules[0]?.content.length).toBe(400);
  expect(normalized.rules[1]?.id).not.toBe("a");
  expect(normalized.rules[1]?.matchType).toBe("fallback");
  expect(normalized.bp.timeoutMs).toBe(180_000);
});

test("旧关键词规则不再匹配；没有兜底时把第一条关键词文案迁成兜底", () => {
  const migrated = normalizeXianyuReplyConfig({
    enabled: true,
    rules: [
      { id: "kw", matchType: "keyword", matchMode: "contains", keywords: ["在吗"], content: "旧关键词回复", priority: 100 },
    ],
  });
  expect(migrated.rules).toEqual([{ id: "fallback", matchType: "fallback", content: "旧关键词回复", enabled: true }]);
});

test("注入脚本语法可编译", () => {
  expect(XIANYU_IM_INJECT).toContain("__shushuXianyuIM");
  expect(() => new Function(XIANYU_IM_INJECT)).not.toThrow();
});

test("回复时段判断默认全天", () => {
  expect(isXianyuReplyWindow(defaultXianyuReplyConfig(), new Date(2026, 0, 1, 3, 0))).toBe(true);
});
