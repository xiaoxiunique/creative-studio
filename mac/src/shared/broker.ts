/// 闲鱼中介（转卖虚拟商品）的纯逻辑和类型：fork 来的商品对应哪个原商品、每档规格怎么供货、订单走到哪一步。
/// 设计：docs/superpowers/specs/2026-12-11-xianyu-broker-design.md。存储在 main/platforms/xianyu/brokerStore.ts。

/** 每档规格的货源：转单（没货，找原卖家）、可重复发（一份内容发给所有人）、库存（一码一用） */
export type SupplyMode = "transfer" | "reusable" | "stock";

export interface BrokerListing {
  myItemId: string;
  accountId: string;
  sourceItemId: string;
  sourceSellerId: string;
  sourceSeller: string;
  createdAt: number;
}

export interface BrokerSku {
  myItemId: string;
  /** 规格值用「 / 」连起来；没规格的商品是 "" */
  skuKey: string;
  /** 对应原商品那一档的 skuKey */
  sourceSkuKey: string;
  mode: SupplyMode;
  /** 可重复发的内容 */
  content: string | null;
}

/** queued 排队等去付款；waiting_payment 等你在原卖家那里付款；paid 付了等原卖家发货；delivered 已转给买家；needs_you 要你处理 */
export type OrderState = "queued" | "waiting_payment" | "paid" | "delivered" | "needs_you";

export interface BrokerOrder {
  /** 闲鱼订单号（字符串：19 位，数字会丢精度） */
  orderId: string;
  accountId: string;
  myItemId: string;
  skuKey: string;
  quantity: number;
  mode: SupplyMode;
  state: OrderState;
  reason: string | null;
  /** 发给买家的内容（码 / 链接），只存本机 */
  delivered: string | null;
  priceCent: number;
  costCent: number;
  createdAt: number;
  paidAt: number | null;
  deliveredAt: number | null;
  /** 买家的闲鱼用户 ID（发货发到「我的商品 + 买家」的会话） */
  buyerId: string;
  /** 转单：去付款前原卖家会话里已有的消息（lineKey 的 JSON 数组），之后新来的第一条是货 */
  baseline: string | null;
  /** 付款后超时，已经提醒过（只提醒一次） */
  stalledAt: number | null;
}

/** 规格值 → skuKey */
export const skuKeyOf = (values: string[]) => values.map((value) => value.trim()).filter(Boolean).join(" / ");

// —— 上架：加价、风险提醒、改写 ——

export type MarkupRule = { kind: "add"; cent: number } | { kind: "percent"; value: number };

export interface BrokerSettings {
  /** 去原卖家那里买货用的闲鱼号；null 是卖货号自己 */
  buyerAccountId: string | null;
  markup: MarkupRule;
}

export const DEFAULT_BROKER_SETTINGS: BrokerSettings = { buyerAccountId: null, markup: { kind: "percent", value: 20 } };

export function applyMarkup(cent: number, rule: MarkupRule): number {
  return rule.kind === "add" ? cent + Math.round(rule.cent) : Math.round(cent * (1 + rule.value / 100));
}

/** 货源风险信号：每组命中一条，说清为什么。只提醒，不拦 */
const RISKS: { words: string[]; why: string }[] = [
  { words: ["共享", "合租"], why: "共享 / 合租账号：多人用一个号，随时可能被封，售后都在你身上" },
  { words: ["破解"], why: "破解：侵权，随时失效" },
  { words: ["永久", "终身"], why: "「永久」「终身」又便宜的，多半撑不久" },
  { words: ["资源", "网盘"], why: "「资源」「网盘」常是没授权的课程、影视、软件" },
  { words: ["概不退", "随时失效"], why: "卖家不担售后：出了问题你来兜" },
];

export function riskSignals(source: { title: string; desc: string }): string[] {
  const text = `${source.title}\n${source.desc}`;
  return RISKS.flatMap((risk) => {
    const hit = risk.words.find((word) => text.includes(word));
    return hit ? [`有「${hit}」：${risk.why}`] : [];
  });
}

/** 让 bp 改写标题和描述的系统提示；style 是用户的通用资料（说话风格） */
export function rewriteSystem(style: string): string {
  return [
    "你帮闲鱼卖家改写商品的标题和描述。卖的是虚拟商品，同款，卖家要把信息写得更清楚、更像自己的。",
    "- 标题最多 30 个字，说清是什么、给什么，不堆关键词、不用夸张词。",
    "- 描述分几行：是什么、包含什么、怎么交付、售后。只写原文里有的事实，不编功能、不承诺原文没有的东西。",
    "- 去掉原卖家的店名、联系方式、表情符号和「恶意差评」这类话。",
    '- 只输出 JSON：{"title": "...", "desc": "..."}',
    style.trim() ? `卖家的说话风格：\n${style.trim()}` : "",
  ].filter(Boolean).join("\n");
}

export function rewriteMessage(source: { title: string; desc: string; skus: { propertyList: { valueText: string }[] }[] }): string {
  const specs = source.skus.map((sku) => sku.propertyList.map((p) => p.valueText).join(" / "));
  return [`原标题：${source.title}`, `原描述：\n${source.desc}`, specs.length ? `规格：${specs.join("；")}` : ""].filter(Boolean).join("\n");
}

/** bp 改写的回答 → {title, desc}；标题截到 30 字；读不懂或标题为空返回 null */
export function parseRewrite(text: string): { title: string; desc: string } | null {
  const body = text.replace(/^```(?:json)?\s*/m, "").replace(/```\s*$/m, "");
  const match = /\{[\s\S]*\}/.exec(body);
  if (!match) return null;
  try {
    const value = JSON.parse(match[0]) as { title?: unknown; desc?: unknown };
    const title = typeof value.title === "string" ? [...value.title.trim()].slice(0, 30).join("") : "";
    if (!title) return null;
    return { title, desc: typeof value.desc === "string" ? value.desc.trim() : "" };
  } catch {
    return null;
  }
}

/** 发布成功后记的对应关系：每档（改名后的）规格对应原商品哪一档，一开始全是转单 */
export function listingFromPublish(
  accountId: string, myItemId: string, source: { itemId: string; sellerId: string; seller: string },
  draft: { skus: { propertyList: { valueText: string }[]; sourceKey?: string }[] }, now: number,
): { listing: BrokerListing; skus: BrokerSku[] } {
  const listing = { myItemId, accountId, sourceItemId: source.itemId, sourceSellerId: source.sellerId, sourceSeller: source.seller, createdAt: now };
  const skus = draft.skus.length === 0
    ? [{ myItemId, skuKey: "", sourceSkuKey: "", mode: "transfer" as const, content: null }]
    : draft.skus.map((sku) => {
      const skuKey = skuKeyOf(sku.propertyList.map((p) => p.valueText));
      return { myItemId, skuKey, sourceSkuKey: sku.sourceKey ?? skuKey, mode: "transfer" as const, content: null };
    });
  return { listing, skus };
}

// —— 客服 IM：会话角色 ——

/** 会话挂的是中介的原商品 → 我是买家（在找原卖家）；别的商品都当买家找我（已卖出、刚发布的照样自动回复）；没商品 → 说不准 */
export function conversationRole(itemId: string | undefined, sourceItemIds: Set<string>): "seller" | "buyer" | "unknown" {
  if (!itemId) return "unknown";
  return sourceItemIds.has(itemId) ? "buyer" : "seller";
}

/** 我是买家的会话里是原卖家在说话，不能当买家咨询去自动回复 */
export const shouldAutoReply = (role: "seller" | "buyer" | "unknown") => role !== "buyer";

// —— 履约 ——

/** 订单是哪一档：没规格的商品只有一档 ""；有规格按发货页的「规格」值（「名:值」，两维用分号隔开）对 skuKey */
export function matchOrderSku(skus: BrokerSku[], spec: string | null): string | null {
  if (skus.length === 1 && skus[0].skuKey === "") return "";
  if (!spec) return null;
  const values = spec.split(/[;；]/).map((part) => part.includes(":") ? part.slice(part.indexOf(":") + 1) : part);
  const key = skuKeyOf(values);
  return skus.find((sku) => sku.skuKey === key)?.skuKey ?? null;
}

export type Fulfillment =
  | { kind: "send"; text: string | null; codes: number }
  | { kind: "transfer" }
  | { kind: "needs_you"; reason: string };

/** 这一单怎么发：可重复发有内容就发；库存够整单就取 n 个码；其余转单；没对上档要你处理 */
export function planFulfillment(sku: BrokerSku | null, quantity: number, stock: number): Fulfillment {
  if (!sku) return { kind: "needs_you", reason: "这一单没对上是哪一档规格" };
  if (sku.mode === "reusable" && sku.content?.trim()) return { kind: "send", text: sku.content.trim(), codes: 0 };
  if (sku.mode === "stock" && stock >= quantity) return { kind: "send", text: null, codes: quantity };
  return { kind: "transfer" };
}

/** 发给买家的话：可重复发的内容，或者一行一个码 */
export const deliveryText = (content: string | null, codes: string[]) => (codes.length ? codes.join("\n") : content ?? "");

export const LOW_STOCK = 2;

// —— 转单 ——

export const TRANSFER_TIMEOUT_MS = 15 * 60_000;
export const STALL_TO_BUYER = "在处理，稍等";

/** 可以去付款的单：每个原卖家同一时间只有一单在「等付款 / 付了等发货」，没有的话取它最早排队的那单 */
export function nextTransfer(orders: BrokerOrder[], sellerOf: (myItemId: string) => string, relayBusy: (sellerId: string) => boolean = () => false): string[] {
  const busy = new Set(orders.filter((o) => o.state === "waiting_payment" || o.state === "paid").map((o) => sellerOf(o.myItemId)));
  const picked = new Map<string, BrokerOrder>();
  for (const o of [...orders].filter((x) => x.state === "queued" && x.mode === "transfer").sort((a, b) => a.createdAt - b.createdAt)) {
    const seller = sellerOf(o.myItemId);
    // 这个原卖家有转问在等回复：他的下一句可能是回答，不能当货，先不开始转单
    if (!busy.has(seller) && !picked.has(seller) && !relayBusy(seller)) picked.set(seller, o);
  }
  return [...picked.values()].sort((a, b) => a.createdAt - b.createdAt).map((o) => o.orderId);
}

export interface ChatLineView {
  dir: "in" | "out";
  text: string;
  card: boolean;
  system: boolean;
}

export const lineKey = (line: ChatLineView) => `${line.card ? "card" : line.system ? "sys" : line.dir}:${line.text}`;

/**
 * 原卖家发来的货：基线之后对方（in）的第一条。文字就是货；卡片 / 图片读不出，不猜，交给你；
 * 订单状态这类系统行跳过。基线对不上（会话内容整个变了）也不猜，交给你。
 */
export function pickDelivery(baseline: string[], lines: ChatLineView[]): { kind: "text"; text: string } | { kind: "ask"; reason: string } | null {
  const keys = lines.map(lineKey);
  let start = 0;
  for (let n = Math.min(baseline.length, keys.length); n > 0; n--) {
    if (baseline.slice(baseline.length - n).join("\n") === keys.slice(0, n).join("\n")) {
      start = n;
      break;
    }
  }
  if (baseline.length > 0 && start === 0) return { kind: "ask", reason: "原卖家会话里的内容和付款前记的对不上，去会话里看货发了没有" };
  const first = lines.slice(start).find((line) => line.dir === "in" && (line.card || !line.system));
  if (!first) return null;
  if (first.card) return { kind: "ask", reason: "原卖家发来的是卡片或图片，读不出内容，去会话里看" };
  return { kind: "text", text: first.text };
}

export const sameDelivery = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

// —— 转问原卖家 ——

export const RELAY_TIMEOUT_MS = 30 * 60_000;
/** 超时之后原卖家才回：这么久以内的照样转给买家 */
export const LATE_REPLY_MS = 24 * 3_600_000;

export interface RelayItem {
  id: number;
  accountId: string;
  sellerId: string;
  buyerSession: string;
  buyerPeer: string;
  myItemId: string;
  text: string;
  createdAt: number;
  sentAt: number | null;
  reply: string | null;
  answeredAt: number | null;
  timedOutAt: number | null;
}

/** 商品资料末尾「问过原卖家的」：下次 bp 直接能答 */
export function appendSourceQa(profile: string, question: string, answer: string): string {
  const line = `- 买家：${question.trim()}　我：${answer.trim()}`;
  const head = "问过原卖家的：";
  return profile.includes(head) ? `${profile.trimEnd()}\n${line}` : `${profile.trimEnd()}\n\n${head}\n${line}`;
}

// —— 待办 ——

export const CLASSIFIED = "已分类";

export interface BrokerTodo {
  kind: "pay" | "classify" | "needs_you" | "relay_timeout" | "low_stock";
  orderId?: string;
  myItemId?: string;
  skuKey?: string;
  text: string;
  at: number;
}

/** 闲鱼页「中介」最上面的待办，新的在前 */
export function brokerTodos(
  orders: BrokerOrder[],
  listings: { listing: BrokerListing; skus: (BrokerSku & { stock: number })[] }[],
  timedOutRelays: { text: string; timedOutAt: number | null }[],
): BrokerTodo[] {
  const todos: BrokerTodo[] = [];
  const listingOf = (myItemId: string) => listings.find((row) => row.listing.myItemId === myItemId);
  const skuLabel = (o: BrokerOrder) => (o.skuKey ? `「${o.skuKey}」` : "");
  /** 去原卖家那里买：写原商品那一档的名字，改过名也不会买错 */
  const sourceLabel = (o: BrokerOrder) => {
    const key = listingOf(o.myItemId)?.skus.find((sku) => sku.skuKey === o.skuKey)?.sourceSkuKey ?? o.skuKey;
    return key ? `「${key}」` : "";
  };
  for (const o of orders) {
    const seller = listingOf(o.myItemId)?.listing.sourceSeller ?? "原卖家";
    if (o.state === "waiting_payment") {
      todos.push({ kind: "pay", orderId: o.orderId, text: `去「${seller}」那里买${sourceLabel(o)} ${o.quantity} 件，付好点「我付好了」`, at: o.createdAt });
    } else if (o.state === "needs_you") {
      todos.push({ kind: "needs_you", orderId: o.orderId, text: o.reason ?? "这一单要你处理", at: o.createdAt });
    }
  }
  // 转单交付过、这一档还是转单、最近一单还没分类的：问原卖家发来的是什么
  const latest = new Map<string, BrokerOrder>();
  for (const o of orders) {
    if (o.state !== "delivered" || o.mode !== "transfer" || !o.delivered) continue;
    const sku = listingOf(o.myItemId)?.skus.find((row) => row.skuKey === o.skuKey);
    if (!sku || sku.mode !== "transfer") continue;
    const key = `${o.myItemId}\n${o.skuKey}`;
    const current = latest.get(key);
    if (!current || (o.deliveredAt ?? 0) > (current.deliveredAt ?? 0)) latest.set(key, o);
  }
  for (const o of latest.values()) {
    if (o.reason === CLASSIFIED) continue;
    const previous = orders.find((x) => x !== o && x.myItemId === o.myItemId && x.skuKey === o.skuKey && x.state === "delivered" && x.delivered && sameDelivery(x.delivered, o.delivered!));
    todos.push({
      kind: "classify", orderId: o.orderId,
      text: `原卖家发来的${skuLabel(o)}是能重复发的，还是一次性的码？${previous ? "（两次一样，可能能重复发）" : ""}`,
      at: o.deliveredAt ?? o.createdAt,
    });
  }
  for (const row of listings) {
    for (const sku of row.skus) {
      if (sku.mode === "stock" && sku.stock <= LOW_STOCK) {
        todos.push({ kind: "low_stock", myItemId: row.listing.myItemId, skuKey: sku.skuKey, text: `${sku.skuKey ? `「${sku.skuKey}」` : "这个商品"}库存只剩 ${sku.stock} 个`, at: 0 });
      }
    }
  }
  for (const relay of timedOutRelays) {
    todos.push({ kind: "relay_timeout", text: `原卖家 30 分钟没回：「${relay.text.slice(0, 40)}」，你来回买家`, at: relay.timedOutAt ?? 0 });
  }
  return todos.sort((a, b) => b.at - a.at);
}
