import type {
  XianyuBpConfig, XianyuImEvent, XianyuItemProfile, XianyuItemSpec, XianyuReplyConfig, XianyuReplyMatchType, XianyuReplyRule,
} from "./types";

/// 闲鱼客服的本地规则匹配。纯函数，主进程和 bun 测试共用；不碰 Electron / 网络。

export const DEFAULT_BP_MODEL = "go3/deepseek-v4.1-flash";

/** bp 的系统提示开头：卖家口吻的规矩；后面接通用资料和这个商品的资料 */
export const BP_SYSTEM_HEADER = `你是闲鱼卖家本人，在回买家发来的消息。每条用户消息都是买家说的话（连发几句会合在一起）。
消息前面可能附了「（前面的聊天）」：那是你没经手的部分（自动回复或我手动回的），只当上下文看；要回的是「（买家现在发来）」后面的话，别重复前面已经说过的。
- 像卖家随手回：简短、口语，一两句话；不要客服腔，不要 markdown、列表。
- 只按下面的资料回答。资料里没有的、拿不准的，别编，也别回「稍等」「我看下」这类话，只输出 [问卖家]，卖家会自己来回。
- 不承诺资料以外的优惠、退款、发货时间；不发微信号、手机号、站外链接（闲鱼会限流）。
- 不需要回的（买家只说了「好的」「谢谢」「嗯」这类），只输出 [不回复]。
- 只输出要发给买家的那句话。
`;

/** 商品资料的模板（界面上的占位提示） */
export const DEFAULT_ITEM_PROFILE = `卖的是：（商品是什么）
价格：（多少钱，能不能讲价）
适用：（支持什么设备 / 不支持什么）
常见问题：
- （问题）：（回答）`;

/** 这个商品有没有写资料 */
export const hasItemProfile = (bp: XianyuBpConfig, itemId: string | undefined) =>
  Boolean(itemId && (bp.items[itemId]?.profile.trim() || bp.items[itemId]?.specs.length));

/** 给 bp 的系统提示：规矩 + 通用资料 + 这个商品的资料（别的商品不放进去，免得串） */
export function buildBpSystem(bp: XianyuBpConfig, itemId: string): string {
  const item = bp.items[itemId];
  const parts = [BP_SYSTEM_HEADER];
  if (bp.common.trim()) parts.push(`通用资料（所有商品都一样）：\n${bp.common.trim()}`);
  parts.push(`这个买家问的商品${item?.title ? `「${item.title}」` : ""}的资料：\n${item?.profile.trim() ?? ""}`);
  if (item?.specs.length) {
    const lines = item.specs.map((spec) => `- ${[spec.name.trim(), [spec.price.trim(), spec.note.trim()].filter(Boolean).join("，")].filter(Boolean).join("：")}`);
    parts.push(`规格（价格和说明按规格分开；问价格、问用谁的账号这类，先分清买家说的是哪个规格，不知道就几个规格都说）：\n${lines.join("\n")}`);
  }
  return parts.join("\n") + "\n";
}

export function newXianyuReplyRule(overrides: Partial<XianyuReplyRule> = {}): XianyuReplyRule {
  return {
    id: `rule-${Math.random().toString(36).slice(2, 10)}`,
    matchType: "fallback",
    content: "",
    enabled: true,
    ...overrides,
  };
}

export function defaultXianyuReplyConfig(): XianyuReplyConfig {
  return {
    enabled: false,
    timeStart: "00:00",
    timeEnd: "23:59",
    delaySec: 2,
    sameReplyIntervalMs: 60_000,
    rules: [
      {
        id: "first", matchType: "first",
        content: "你好，我在的，有什么可以帮您？", enabled: true,
      },
      {
        id: "fallback", matchType: "fallback",
        content: "稍等，我看一下再回复您。", enabled: false,
      },
    ],
    bp: {
      enabled: false,
      model: DEFAULT_BP_MODEL,
      common: "",
      items: {},
      fallback: true,
      timeoutMs: 60_000,
    },
  };
}

const MATCH_TYPES: XianyuReplyMatchType[] = ["first", "system", "fallback"];

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});
const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const asNumber = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const asBool = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));

function asTime(value: unknown, fallback: string): string {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(asString(value)) ? asString(value) : fallback;
}

function itemSpecs(input: unknown): XianyuItemSpec[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((value) => asRecord(value))
    .map((spec) => ({ name: asString(spec.name).slice(0, 40), price: asString(spec.price).slice(0, 20), note: asString(spec.note).slice(0, 300) }))
    .filter((spec) => spec.name.trim() || spec.price.trim())
    .slice(0, 10);
}

function itemProfiles(input: unknown): Record<string, XianyuItemProfile> {
  const items: Record<string, XianyuItemProfile> = {};
  for (const [id, value] of Object.entries(asRecord(input)).slice(0, 200)) {
    if (!/^\d+$/.test(id) || !value || typeof value !== "object") continue;
    const item = asRecord(value);
    items[id] = { title: asString(item.title).slice(0, 100), profile: asString(item.profile).slice(0, 4000), specs: itemSpecs(item.specs) };
  }
  return items;
}

/** 存进 kv / 从界面读回来时统一清洗，防止坏数据把匹配循环卡住 */
export function normalizeXianyuReplyConfig(input: unknown): XianyuReplyConfig {
  const base = defaultXianyuReplyConfig();
  const source = asRecord(input);
  const rulesInput = Array.isArray(source.rules) ? source.rules : base.rules;
  const ids = new Set<string>();
  const rules: XianyuReplyRule[] = [];
  let legacyKeyword = "";
  for (const [index, value] of rulesInput.slice(0, 50).entries()) {
    const rule = asRecord(value);
    const rawType = asString(rule.matchType);
    // 旧版的关键词规则不再匹配；保留第一条的文案，放在没有兜底时当兜底
    if (rawType === "keyword") {
      if (!legacyKeyword) legacyKeyword = asString(rule.content).slice(0, 400);
      continue;
    }
    const matchType = MATCH_TYPES.includes(rawType as XianyuReplyMatchType)
      ? rawType as XianyuReplyMatchType : "fallback";
    let id = asString(rule.id).trim() || `rule-${index + 1}`;
    while (ids.has(id)) id = `${id}-${index + 1}`;
    ids.add(id);
    rules.push({
      id,
      matchType,
      content: asString(rule.content).slice(0, 400),
      enabled: asBool(rule.enabled, true),
    });
  }
  if (legacyKeyword && !rules.some((rule) => rule.matchType === "fallback")) {
    rules.push({ id: "fallback", matchType: "fallback", content: legacyKeyword, enabled: true });
  }
  // 以前叫 llm（直连 HTTP 接口），开关和模式沿用过来
  const bpSource = asRecord(source.bp ?? source.llm);
  const bp: XianyuBpConfig = {
    enabled: asBool(bpSource.enabled, base.bp.enabled),
    model: asString(source.bp ? bpSource.model : undefined, base.bp.model).trim().slice(0, 100) || base.bp.model,
    // 只有一份资料的那版（prompt）整份放进通用资料
    common: asString(source.bp ? bpSource.common ?? bpSource.prompt : undefined, base.bp.common).slice(0, 4000),
    items: itemProfiles(bpSource.items),
    fallback: asBool(bpSource.fallback, base.bp.fallback),
    timeoutMs: clamp(asNumber(bpSource.timeoutMs, base.bp.timeoutMs), 5000, 180_000),
  };
  return {
    enabled: asBool(source.enabled, base.enabled),
    timeStart: asTime(source.timeStart, base.timeStart),
    timeEnd: asTime(source.timeEnd, base.timeEnd),
    delaySec: clamp(asNumber(source.delaySec, base.delaySec), 0, 30),
    sameReplyIntervalMs: clamp(asNumber(source.sameReplyIntervalMs, base.sameReplyIntervalMs), 0, 86_400_000),
    rules,
    bp,
  };
}

const minutesOf = (time: string): number | null => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** 回复时段；跨午夜（如 22:00–02:00）也算 */
export function isXianyuReplyWindow(config: XianyuReplyConfig, now = new Date()): boolean {
  const start = minutesOf(config.timeStart);
  const end = minutesOf(config.timeEnd);
  if (start === null || end === null || start === end) return true;
  const current = now.getHours() * 60 + now.getMinutes();
  return start < end ? current >= start && current <= end : current >= start || current <= end;
}

export interface XianyuMatchContext {
  now?: Date;
  isFirstMessage?: boolean;
  isSystem?: boolean;
  /** 这个会话里刚刚发过的规则 id（用于 sameReplyIntervalMs 冷却） */
  recentRuleIds?: Set<string>;
}

export interface XianyuReplyMatch {
  rule: XianyuReplyRule;
  text: string;
}


export interface XianyuReplyPlan {
  /** 马上按规则发的回复（0–2 条） */
  replies: XianyuReplyMatch[];
  /** 要不要交给 bp */
  askBp: boolean;
  /** bp 没答上来时发的兜底规则 */
  bpFallback: XianyuReplyMatch | null;
}

const NOTHING: XianyuReplyPlan = { replies: [], askBp: false, bpFallback: null };

/**
 * 这一条买家消息怎么回。顺序：系统消息 → 首次 → bp / 兜底。
 * - 回复时段外、命中的规则还在冷却里：什么都不发，也不问 bp（冷却是为了别重复回，不是换 bp 来回）。
 * - 开了 bp：问 bp；兜底规则只在 bp 失败且 config.bp.fallback 时发。
 */
export function planXianyuReply(
  config: XianyuReplyConfig,
  event: XianyuImEvent,
  context: XianyuMatchContext = {},
): XianyuReplyPlan {
  if (!config.enabled || event.direction !== "in") return NOTHING;
  const text = event.text.trim();
  if (!text) return NOTHING;
  if (!isXianyuReplyWindow(config, context.now ?? new Date())) return NOTHING;
  const recent = context.recentRuleIds ?? new Set<string>();
  const usable = (rule: XianyuReplyRule) => rule.enabled && rule.content.trim().length > 0;
  const match = (rule: XianyuReplyRule): XianyuReplyMatch => ({ rule, text: rule.content.trim() });
  // 开了 bp 但这个商品没写资料：不交给 bp，照没开 bp 处理（直接走兜底）
  const bp = config.bp.enabled && hasItemProfile(config.bp, event.itemId);

  if (context.isSystem === true || event.system === true) {
    const rule = config.rules.find((candidate) => usable(candidate) && candidate.matchType === "system");
    return rule && !recent.has(rule.id) ? { ...NOTHING, replies: [match(rule)] } : NOTHING;
  }

  if (context.isFirstMessage) {
    const first = config.rules.find((candidate) => usable(candidate) && candidate.matchType === "first" && !recent.has(candidate.id));
    if (first) return { ...NOTHING, replies: [match(first)] };
  }

  const fallback = config.rules.find((candidate) => usable(candidate) && candidate.matchType === "fallback");
  const fallbackMatch = fallback && !recent.has(fallback.id) ? match(fallback) : null;
  if (bp) return { replies: [], askBp: true, bpFallback: config.bp.fallback ? fallbackMatch : null };
  return { ...NOTHING, replies: fallbackMatch ? [fallbackMatch] : [] };
}

/** 只要规则回复（不含 bp）的旧接口 */
export function matchXianyuReplies(
  config: XianyuReplyConfig,
  event: XianyuImEvent,
  context: XianyuMatchContext = {},
): XianyuReplyMatch[] {
  return planXianyuReply({ ...config, bp: { ...config.bp, enabled: false } }, event, context).replies;
}

const ECHO_MS = 10 * 60_000;
const BURST_MS = 2 * 60_000;
const BURST_MAX = 6;
const MANUAL_PAUSE_MS = 30 * 60_000;
const STALL_MS = 30 * 60_000;

const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * 自动回复的保险，按会话记：
 * - 回声：10 分钟内自己发过的话又被认成买家消息（方向认错），不回；
 * - 刷屏：2 分钟内最多自动回 6 条；
 * - 卖家亲自回过的会话停 30 分钟；bp 答不上来时的「稍等」30 分钟内只发一次。
 * 时间都由调用方传进来，方便测试。
 */
export class XianyuReplyGuard {
  private sent = new Map<string, { text: string; at: number }[]>();
  private manualAt = new Map<string, number>();
  private stallAt = new Map<string, number>();

  /** 卖家自己在这个会话里回了话：自动回复让开 30 分钟 */
  noteManual(session: string, now: number): void {
    this.manualAt.set(session, now);
  }

  isPaused(session: string, now: number): boolean {
    const at = this.manualAt.get(session);
    return at !== undefined && now - at < MANUAL_PAUSE_MS;
  }

  /** bp 答不上来时先回一句「稍等」；同一个会话 30 分钟内只回一次，返回这次该不该回 */
  takeStall(session: string, now: number): boolean {
    const at = this.stallAt.get(session);
    if (at !== undefined && now - at < STALL_MS) return false;
    this.stallAt.set(session, now);
    return true;
  }

  noteSent(session: string, text: string, now: number): void {
    const list = (this.sent.get(session) ?? []).filter((item) => now - item.at < ECHO_MS);
    list.push({ text, at: now });
    this.sent.set(session, list.slice(-50));
  }

  isEcho(session: string, text: string, now: number): boolean {
    return (this.sent.get(session) ?? []).some((item) => now - item.at < ECHO_MS && sameText(item.text, text));
  }

  allowReply(session: string, now: number): boolean {
    return (this.sent.get(session) ?? []).filter((item) => now - item.at < BURST_MS).length < BURST_MAX;
  }
}
