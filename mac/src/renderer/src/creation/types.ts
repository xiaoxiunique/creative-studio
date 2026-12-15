/**
 * 创作接口（amux `/api/creation/*`）的数据形状，字段名照 amux 的 JSON 和手机 App 的
 * CreationModels.swift。路径都相对项目目录，`client.mediaUrl` 把它变成地址。
 * 纯类型和纯函数，不碰 DOM 和 React，bun 测试里可直接引入。
 */

export type CreationKind = "video" | "image";

export type RunStatus =
  | "starting" | "acking" | "working" | "done" | "replied"
  | "interrupting" | "superseded" | "failed" | "interrupted";

/** 这一轮有（或马上有）bp 在做 */
export function isActiveRun(status: RunStatus): boolean {
  return status === "starting" || status === "acking" || status === "working" || status === "interrupting";
}

export type QuoteKind = "segment" | "output" | "image" | "doc" | "frame";

export interface CreationQuote {
  kind: QuoteKind;
  version: string;
  label: string;
  segment?: string | null;
  t0?: number | null;
  t1?: number | null;
  at?: number | null;
  file?: string | null;
  /** 截下的一帧，只发一次 data URL；服务端存成文件 */
  image?: string | null;
  imagePath?: string | null;
}

export interface CreationRun {
  systemNotice?: string;
  id: string;
  kind: "create" | "feedback";
  text: string;
  quotes: CreationQuote[];
  mergedFrom: string[];
  status: RunStatus;
  ack: string;
  stage: string | null;
  progress: number;
  etaSeconds: number | null;
  changes: string[];
  reply: string;
  version: string | null;
  durationDelta: number | null;
  error: string | null;
  retryable: boolean;
  startedAt: string;
  endedAt: string | null;
}

export interface CreationLatest {
  version: string;
  created: string;
  duration?: number | null;
  cover?: string | null;
  output?: string | null;
}

export interface CreationProject {
  name: string;
  tier: string;
  title: string;
  kind: CreationKind;
  versions: number;
  latest: CreationLatest | null;
  finalVersion: string | null;
  run: CreationRun | null;
  lastMessage: string | null;
  /** 已经发出去的平台（拍板的平台 id），按第一次发的顺序；旧版 amux 没有这个字段 */
  published?: string[];
  /** 项目属于什么，比如做它的运营选题（选题的产品名）；旧版 amux 没有这个字段 */
  tags?: string[];
  updatedAt: string;
}

export interface CreationSegment {
  id: string;
  t0: number;
  dur: number;
  change: string;
  file?: string | null;
}

export interface CreationVersion {
  version: string;
  created: string;
  note: string;
  duration?: number | null;
  outputs: string[];
  images: string[];
  docs: string[];
  segments: CreationSegment[];
  final: boolean;
}

export type PublicationStatus = "drafting" | "drafted" | "publishing" | "published" | "failed" | "unknown" | "draftfailed";

/** 发布中的一单：写稿或发帖时有 bp 在跑 */
export function isActivePublication(status: PublicationStatus): boolean {
  return status === "drafting" || status === "publishing";
}

/** 发布对话里的一条：用户说的话，或一版文案 */
export interface PublicationEntry {
  kind: string;
  text: string;
  title: string;
  desc: string;
  at: string;
  /** 只有 B 站有；旧服务端不发 */
  tags?: string[] | null;
}

/** 某个版本发往小红书 / 视频号 / 抖音 / B 站的一单，由服务端推进 */
export interface CreationPublication {
  id: string;
  version: string;
  platform: string;
  accountId: string;
  nickname: string;
  status: PublicationStatus;
  title: string;
  desc: string;
  noteId?: string | null;
  url?: string | null;
  error?: string | null;
  createdAt: string;
  publishStartedAt?: string | null;
  publishedAt?: string | null;
  /** 旧服务端不发 */
  entries?: PublicationEntry[] | null;
  /** 发帖进行中在做什么 */
  stage?: string | null;
  /** 运营计划定好的公开发布，不在这里改稿 */
  public?: boolean | null;
  /** B 站的标签（别的平台是空的）；旧服务端不发 */
  tags?: string[] | null;
  /** 谁看得见："public"（现在每条都公开发）；以前的记录没有，按老规则 */
  audience?: string | null;
}

/** 项目对应的运营某一天（详情的 `opsDay`）；当天的其余字段原样留着 */
export interface OpsDayRef {
  plan: string;
  postAt: string;
  nickname: string;
  [key: string]: unknown;
}

/** `GET /api/creation/projects/{name}`：项目字段平铺在顶层，另有 brief、各版本（新的在前）、发布记录（新的在前） */
export interface CreationProjectDetail extends CreationProject {
  brief: string;
  versionList: CreationVersion[];
  publications: CreationPublication[];
  opsDay: OpsDayRef | null;
}

/** Mac 上拍板里的小红书 / 视频号 / 抖音账号（`/api/creation/publish/accounts`） */
export interface PublishAccount {
  platform: string;
  accountId: string;
  nickname: string;
  status: string;
  statusLabel: string;
  selectable: boolean;
}

/** 新项目可选的风格（`/api/creation/styles`）；`cover` / `output` 是 `project` 里的路径 */
export interface CreationStyle {
  id: string;
  title: string;
  summary: string;
  project: string;
  cover?: string | null;
  output?: string | null;
}

/** 可选配音（`/api/creation/voices`），第一个是默认 */
export interface CreationVoice {
  id: string;
  title: string;
  summary: string;
}

/** 新建项目前定下的风格、比例、配音；`style` 为 null 是不照搬任何项目 */
export interface CreationSpec {
  style: string | null;
  ratio: string;
  /** 空串用服务端默认（列表第一个） */
  voice: string;
  /** 做这个项目的模型（`/api/creation/models` 的 id）；空串是默认模型 */
  model: string;
}

/** 新建项目能选的模型；id 空串是默认 */
export interface CreationModel {
  id: string;
  label: string;
}

export function toModel(v: unknown): CreationModel {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : "";
  return { id, label: typeof o.label === "string" && o.label ? o.label : id };
}

export const RATIOS = ["3:4", "9:16", "16:9"];

export const DEFAULT_SPEC: CreationSpec = { style: null, ratio: "3:4", voice: "", model: "" };

/** 发给服务端的 spec；不选风格是 "free" */
export function specJson(spec: Pick<CreationSpec, "style" | "ratio" | "voice">): { style: string; ratio: string; voice: string } {
  return { style: spec.style ?? "free", ratio: spec.ratio, voice: spec.voice };
}

/** 新建项目的请求体：模型单独一项（项目以后每一轮都用它），不混在规格里 */
export function createBody(text: string, quotes: CreationQuote[], spec: CreationSpec) {
  return { request: text, quotes, spec: specJson(spec), model: spec.model };
}

/** 仓库还有 current 就留着，否则取第一个；列表空就保留 */
export function pickVoice(current: string, voices: CreationVoice[]): string {
  return voices.some((v) => v.id === current) ? current : voices[0]?.id ?? current;
}

/** 拉不到配音列表时用（手机上的 CreationVoice.fallback） */
export const FALLBACK_VOICES: CreationVoice[] = [
  { id: "xiaoxiao", title: "晓晓（女）", summary: "edge-tts" },
  { id: "yunxi", title: "云希（男）", summary: "edge-tts" },
  { id: "none", title: "不要配音", summary: "" },
];

/** `/api/creation/ws` 的一帧 */
export type CreationEvent =
  | { type: "hello"; projects: CreationProject[] }
  | { type: "run"; project: string; run: CreationRun }
  | { type: "ack"; project: string; runId: string; delta: string }
  | { type: "publication"; project: string; publication: CreationPublication };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/** 把 WebSocket 收到的 JSON 认成事件；不认识的 type 或缺字段给 null（直接丢掉） */
export function parseEvent(raw: unknown): CreationEvent | null {
  if (!isObj(raw)) return null;
  switch (raw.type) {
    case "hello":
      return Array.isArray(raw.projects) ? { type: "hello", projects: raw.projects as CreationProject[] } : null;
    case "run":
      return isStr(raw.project) && isObj(raw.run) && isStr(raw.run.id)
        ? { type: "run", project: raw.project, run: raw.run as unknown as CreationRun }
        : null;
    case "ack":
      return isStr(raw.project) && isStr(raw.runId) && isStr(raw.delta)
        ? { type: "ack", project: raw.project, runId: raw.runId, delta: raw.delta }
        : null;
    case "publication":
      return isStr(raw.project) && isObj(raw.publication) && isStr(raw.publication.id)
        ? { type: "publication", project: raw.project, publication: raw.publication as unknown as CreationPublication }
        : null;
    default:
      return null;
  }
}

/** 项目详情，旧服务端缺的字段补缺省 */
export function toDetail(raw: unknown): CreationProjectDetail {
  const o = (isObj(raw) ? raw : {}) as Partial<CreationProjectDetail>;
  return {
    ...(o as CreationProject),
    brief: o.brief ?? "",
    versionList: o.versionList ?? [],
    publications: o.publications ?? [],
    opsDay: o.opsDay ?? null,
  };
}

/** 发布账号；旧 hub 只列小红书且不写 platform */
export function toPublishAccount(raw: unknown): PublishAccount {
  const o = (isObj(raw) ? raw : {}) as Partial<PublishAccount>;
  return { ...(o as PublishAccount), platform: o.platform ?? "xiaohongshu" };
}

/** 配音；summary 可缺 */
export function toVoice(raw: unknown): CreationVoice {
  const o = (isObj(raw) ? raw : {}) as Partial<CreationVoice>;
  return { ...(o as CreationVoice), summary: o.summary ?? "" };
}
