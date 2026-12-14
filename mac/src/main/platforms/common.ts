// 平台层共用：错误类型（对照 Swift PlatformError）、取值工具、带超时的请求。

export type PlatformErrorKind =
  | "unsupported" | "loginRequired" | "rateLimited" | "riskVerification" | "accountBanned" | "network" | "failed";

const DEFAULT_MESSAGE: Record<PlatformErrorKind, string> = {
  unsupported: "该平台暂不支持此功能",
  loginRequired: "登录已失效，请重新登录",
  rateLimited: "操作太频繁，请稍后再试",
  riskVerification: "平台要求安全验证，请在平台页面里完成验证后重试",
  accountBanned: "账号已被平台限制",
  network: "网络连接失败，请检查网络后重试",
  failed: "操作失败",
};

export class PlatformError extends Error {
  readonly kind: PlatformErrorKind;
  constructor(kind: PlatformErrorKind, message?: string) {
    super(message ?? DEFAULT_MESSAGE[kind]);
    this.kind = kind;
  }
  static failed = (message: string) => new PlatformError("failed", message);
  static network = (message?: string) => new PlatformError("network", message);
  static loginRequired = () => new PlatformError("loginRequired");
  static risk = () => new PlatformError("riskVerification");
}

/** 用电脑上的微信续登录，授权进来的是另一个号：电脑上的微信不是这个账号的 */
export class OtherWechatAccount extends PlatformError {
  constructor(message: string) {
    super("failed", message);
  }
}

export const isPlatformError = (error: unknown, kind?: PlatformErrorKind): error is PlatformError =>
  error instanceof PlatformError && (kind === undefined || error.kind === kind);

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 非空字符串；数字转字符串 */
export function str(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text : null;
}

/** 兼容数字与「1.2万」「3亿」「10+」这类展示文本 */
export function count(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  let text = str(value)?.replaceAll(",", "").replaceAll("+", "");
  if (!text) return null;
  let multiplier = 1;
  if (text.endsWith("万") || text.toLowerCase().endsWith("w")) {
    multiplier = 10_000;
    text = text.slice(0, -1);
  } else if (text.endsWith("亿")) {
    multiplier = 100_000_000;
    text = text.slice(0, -1);
  }
  const number = Number(text);
  return Number.isFinite(number) ? Math.trunc(number * multiplier) : null;
}

/** 指标表：值能解析成数的才放进去 */
export function metrics(pairs: Array<[string, unknown]>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, value] of pairs) {
    const number = count(value);
    if (number !== null) result[key] = number;
  }
  return result;
}

export const asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};

export const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : []);

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function https(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return "https://" + url.slice("http://".length);
  return url;
}

/** Node fetch，统一把网络错误转成 PlatformError.network */
export async function request(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 30_000, ...rest } = init;
  try {
    return await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw PlatformError.network();
  }
}

export interface PlatformProfile {
  uid: string;
  nickname: string;
  avatarUrl: string | null;
  handle: string | null;
  metrics: Record<string, number>;
  extra: Record<string, string>;
}

export interface PlatformPost {
  id: string;
  type: "note" | "video" | "image" | "item";
  title: string | null;
  text: string | null;
  coverUrl: string | null;
  url: string | null;
  visibility: "public" | "unlisted" | "private" | "sold" | "offShelf" | null;
  publishedAt: number | null;
  metrics: Record<string, number>;
  extra: Record<string, string>;
}

export interface PostPage {
  posts: PlatformPost[];
  nextCursor: string | null;
}

/** 资料就是「当前登录的是谁」的平台（微博、快手、头条，续登录也按 uid 比）：资料的 uid 不是这个账号，就是分区登成了别的号
 *  （例如续登录时电脑上的微信不是这个号，平台给它新建了一个）。别的平台资料里的 id 不一定和账号同一种，不判断 */
export function loggedInAsOther(platform: string, accountUid: string, profile: PlatformProfile | null): boolean {
  return ["weibo", "kuaishou", "toutiao"].includes(platform) && !!profile?.uid && profile.uid !== accountUid;
}
