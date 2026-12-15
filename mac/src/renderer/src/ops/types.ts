/** amux `/api/ops/*` 的数据：选题（计划）、它每天的条目、看板旁边的数据。照 hub/src/serve/ops 的 JSON 形状 */

export type ItemStatus =
  | "planned" | "generating" | "review" | "confirmed" | "posting" | "posted" | "failed" | "skipped" | "unclear";

export interface PlatformCopy {
  title: string;
  desc: string;
}

export interface PlatformPost {
  due: string;
  status: ItemStatus;
  accountId: string;
  nickname: string;
  publication: string | null;
  url: string | null;
  error: string | null;
}

export interface OpsItem {
  id: string;
  date: string;
  slot: number;
  /** 本地 `YYYY-MM-DDTHH:MM`：现在排到的发布时间 */
  postAt: string;
  category: string;
  topic: string;
  titleWhy: string;
  brief: string;
  copy: Record<string, PlatformCopy>;
  project: string | null;
  status: ItemStatus;
  confirmedVersion: string | null;
  posts: Record<string, PlatformPost>;
  error: string | null;
  /** 第一个平台的标题 */
  title: string;
  /** 项目最新一版，确认时要带上 */
  latestVersion: string | null;
  /** 正在重做时要换掉的那一版（新版出来前不会再被确认） */
  redoFrom: string | null;
}

export interface TopicAccount {
  platform: string;
  accountId: string;
  nickname: string;
}

export interface Slots {
  weekday: string[];
  weekend: string[];
}

export interface Topic {
  name: string;
  product: string;
  template: string;
  accounts: TopicAccount[];
  positioning: string;
  voice: string;
  perDay: number;
  slots: Slots;
  /** 其中发 1–3 分钟短视频的时段；设置页不改，保存时原样带回 */
  shortSlots: Slots;
  autoPublish: boolean;
  minSamples: number;
  explore: number;
  categories: string[];
  planAt: string;
  /** 设置页不改，保存时原样带回去 */
  productPath: string;
  diskMinGb: number;
  /** 最短几分钟，0 是没设（选题按 10） */
  minMinutes: number;
  /** 用户写的做法，新选题不填就沿用所选项目的风格 */
  method: string;
  /** 老式计划（一个小红书号、每天一条）的字段，选题不用 */
  accountId: string;
  nickname: string;
  postAt: string;
  direction: string;
}

type BestPost = { title: string; platform: string; views: number };

export interface PlatformStats {
  loading: boolean;
  failed: boolean;
  viewsTotal: number | null;
  followers: number | null;
  followersDelta30d: number | null;
  best: BestPost[];
  views7d: number[];
  median30d: number;
  collectRate7d: number;
}

export interface OpsMessage {
  role: "user" | "agent";
  text: string;
  at: string;
  status: string | null;
}

/** 列表带回各计划的全部条目，不含概览的统计和对话。 */
export interface PlanSummary {
  plan: Topic;
  items: OpsItem[];
}

export interface TopicDetail extends PlanSummary {
  direction: { text: string };
  stats: Record<string, PlatformStats>;
  best: BestPost[];
  limits: { itemId: string; platform: string; title: string }[];
  autoPublish: boolean;
  messages: OpsMessage[];
  agentBusy: boolean;
  generating: boolean;
}

const rec = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function toOpsItem(v: unknown): OpsItem {
  const o = rec(v);
  const copy: Record<string, PlatformCopy> = {};
  for (const [p, c] of Object.entries(rec(o.copy))) copy[p] = { title: str(rec(c).title), desc: str(rec(c).desc) };
  const posts: Record<string, PlatformPost> = {};
  for (const [p, x] of Object.entries(rec(o.posts))) {
    const r = rec(x);
    posts[p] = {
      due: str(r.due), status: (str(r.status) || "planned") as ItemStatus, accountId: str(r.accountId), nickname: str(r.nickname),
      publication: str(r.publication) || null, url: str(r.url) || null, error: str(r.error) || null,
    };
  }
  return {
    id: str(o.id), date: str(o.date), slot: num(o.slot, 1), postAt: str(o.postAt), category: str(o.category), topic: str(o.topic),
    titleWhy: str(o.titleWhy), brief: str(o.brief), copy, project: str(o.project) || null,
    status: (str(o.status) || "planned") as ItemStatus, confirmedVersion: str(o.confirmedVersion) || null, posts,
    error: str(o.error) || null, title: str(o.title) || Object.values(copy)[0]?.title || "",
    latestVersion: str(o.latestVersion) || null, redoFrom: str(o.redoFrom) || null,
  };
}

export function toTopic(v: unknown): Topic {
  const o = rec(v);
  return {
    name: str(o.name), product: str(o.product), template: str(o.template),
    accounts: (Array.isArray(o.accounts) ? o.accounts : []).map((a) => ({
      platform: str(rec(a).platform), accountId: str(rec(a).accountId), nickname: str(rec(a).nickname),
    })),
    positioning: str(o.positioning), voice: str(o.voice), perDay: num(o.perDay), autoPublish: o.autoPublish === true,
    slots: { weekday: strs(rec(o.slots).weekday), weekend: strs(rec(o.slots).weekend) },
    shortSlots: { weekday: strs(rec(o.shortSlots).weekday), weekend: strs(rec(o.shortSlots).weekend) },
    minSamples: num(o.minSamples, 4), explore: num(o.explore, 1), categories: strs(o.categories), planAt: str(o.planAt) || "18:00",
    productPath: str(o.productPath), diskMinGb: num(o.diskMinGb, 30), minMinutes: num(o.minMinutes), method: str(o.method),
    accountId: str(o.accountId), nickname: str(o.nickname), postAt: str(o.postAt), direction: str(o.direction),
  };
}

const optionalNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const bestPosts = (v: unknown): BestPost[] => (Array.isArray(v) ? v : []).map((b) => ({
  title: str(rec(b).title), platform: str(rec(b).platform), views: num(rec(b).views),
}));

export function toDetail(v: unknown): TopicDetail {
  const o = rec(v);
  const stats: Record<string, PlatformStats> = {};
  for (const [p, s] of Object.entries(rec(o.stats))) {
    const r = rec(s);
    stats[p] = {
      loading: r.loading === true, failed: r.failed === true,
      viewsTotal: optionalNumber(r.viewsTotal), followers: optionalNumber(r.followers),
      followersDelta30d: optionalNumber(r.followersDelta30d), best: bestPosts(r.best),
      views7d: (Array.isArray(r.views7d) ? r.views7d : []).map((x) => num(x)), median30d: num(r.median30d), collectRate7d: num(r.collectRate7d),
    };
  }
  return {
    plan: toTopic(o.plan),
    items: (Array.isArray(o.items) ? o.items : []).map(toOpsItem),
    direction: { text: str(rec(o.direction).text) },
    stats,
    best: bestPosts(o.best),
    limits: (Array.isArray(o.limits) ? o.limits : []).map((l) => ({ itemId: str(rec(l).itemId), platform: str(rec(l).platform), title: str(rec(l).title) })),
    autoPublish: o.autoPublish === true,
    messages: (Array.isArray(o.messages) ? o.messages : []).map((m) => ({
      role: rec(m).role === "user" ? "user" : "agent", text: str(rec(m).text), at: str(rec(m).at), status: str(rec(m).status) || null,
    })),
    agentBusy: o.agentBusy === true,
    generating: o.generating === true,
  };
}

export type AssistantAgent = "claude" | "codex";

export interface AssistantMessage {
  role: "user" | "agent";
  text: string;
  at: string;
  status: "working" | "done" | "failed" | null;
  agent: AssistantAgent | null;
}

/** 运营助手（`/api/ops/assistant`）：看得到所有选题的那个对话 */
export interface AssistantState {
  agent: AssistantAgent;
  busy: boolean;
  /** 它正在做的事，只在 busy 时有 */
  progress: string | null;
  messages: AssistantMessage[];
}

const agentOf = (v: unknown): AssistantAgent | null => (v === "claude" || v === "codex" ? v : null);

export function toAssistant(v: unknown): AssistantState {
  const o = rec(v);
  const busy = o.busy === true;
  return {
    agent: agentOf(o.agent) ?? "claude",
    busy,
    progress: busy ? str(o.progress) || null : null,
    messages: (Array.isArray(o.messages) ? o.messages : []).map((m) => {
      const r = rec(m);
      const s = str(r.status);
      return {
        role: r.role === "user" ? "user" : "agent", text: str(r.text), at: str(r.at),
        status: s === "working" || s === "done" || s === "failed" ? s : null, agent: agentOf(r.agent),
      };
    }),
  };
}
