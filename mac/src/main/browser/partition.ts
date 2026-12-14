import { randomUUID } from "node:crypto";
import type { PlatformId } from "@shared/types";
import { ports, type Cookie, type CookieSetDetails } from "../../ports";

/// 账号分区：每个账号一个 `persist:` 分区，Cookie、localStorage、平台安全密钥都留在里面，
/// 登录、检测、打开页面、发布都用它（不再清数据再注入 Cookie，那会让抖音写操作判成会话被盗用）。

const chromeMajor = process.versions.chrome.split(".")[0];
/** 和内嵌 Chromium 同版本的 Chrome 标识，去掉 Electron / 应用名 */
export const USER_AGENT =
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;

export const COOKIE_DOMAIN: Record<PlatformId, string> = {
  xiaohongshu: "xiaohongshu.com",
  douyin: "douyin.com",
  xianyu: "goofish.com",
  channels: "weixin.qq.com",
  xiaomifeng: "mifengs.com",
  zuiyou: "izuiyou.com",
  threads: "threads.com",
  weibo: "weibo.com",
  toutiao: "toutiao.com",
  wechat_mp: "mp.weixin.qq.com",
  kuaishou: "kuaishou.com",
  bilibili: "bilibili.com",
  youtube: "youtube.com",
};

/** 链接属于哪个平台：只认 http(s)，主机是平台域名或它的子域名；别的返回 null */
export function platformOfUrl(url: string): PlatformId | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const match = (Object.entries(COOKIE_DOMAIN) as Array<[PlatformId, string]>)
    .find(([, domain]) => host === domain || host.endsWith("." + domain));
  return match?.[0] ?? null;
}

export const LOGIN_URL: Record<PlatformId, string> = {
  xiaohongshu: "https://www.xiaohongshu.com/explore",
  douyin: "https://creator.douyin.com/creator-micro/home",
  xianyu: "https://www.goofish.com/personal",
  channels: "https://channels.weixin.qq.com/platform/home",
  // 这两个平台没有网页登录，登录窗口默认走「粘贴凭据」，这里只作为打开平台页的地址
  xiaomifeng: "https://api.mifengs.com/",
  zuiyou: "https://www.izuiyou.com/",
  threads: "https://www.threads.com/",
  // 整页的登录页（不是弹窗），下面有「微信登录」（见 weibo/renew）
  weibo: "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F",
  toutiao: "https://mp.toutiao.com/profile_v4/index",
  // 创作者中心的登录没有微信登录；主站的微信登录直接跳微信登录页，回来后由登录窗口去创作者中心（见 kuaishou/renew）
  kuaishou: "https://www.kuaishou.com/thirdPart/wechat",
  // 首页登录框里就有「微信快捷登录」（电脑上的微信开着时），也可以切到扫码
  wechat_mp: "https://mp.weixin.qq.com/",
  // 没登录时创作中心会跳到 passport 登录，登录后跳回来
  bilibili: "https://member.bilibili.com/platform/home",
  // 没登录时 Studio 跳 accounts.google.com，登录后经 youtube.com/signin 跳回来，youtube.com 上才有 SAPISID
  youtube: "https://studio.youtube.com/",
};

/** 登录态 Cookie：值变了才算新登录（小红书访客也有 web_session） */
export const SESSION_COOKIES: Record<PlatformId, string[]> = {
  xiaohongshu: ["web_session"],
  douyin: ["sessionid", "sessionid_ss"],
  xianyu: ["unb"],
  channels: ["sessionid"],
  xiaomifeng: [],
  zuiyou: [],
  threads: ["sessionid"],
  weibo: ["SUB"],
  toutiao: ["sessionid", "sessionid_ss", "sid_tt"],
  kuaishou: ["kuaishou.web.cp.api_st", "kuaishou.server.webday7_st"],
  wechat_mp: ["slave_sid"],
  bilibili: ["SESSDATA"],
  youtube: ["SAPISID"],
};

/// 会话 Cookie 可能写在别的域（微博 SUB 常在 .sina.com.cn），登录轮询要一起看
export const SESSION_COOKIE_DOMAINS: Partial<Record<PlatformId, string[]>> = {
  weibo: ["weibo.com", "sina.com.cn", "weibo.cn"],
  kuaishou: ["kuaishou.com"],
  threads: ["threads.com", "instagram.com"],
};

export const newPartition = () => `persist:acct-${randomUUID()}`;

export async function cookies(partition: string, domain: string): Promise<Cookie[]> {
  const all = await ports().partition.cookies(partition);
  return all.filter((cookie) => (cookie.domain ?? "").replace(/^\./, "").endsWith(domain));
}

/** `name=value; …`，同名只留一个（更具体的域名优先） */
export function cookieHeader(list: Cookie[]): string {
  const sorted = [...list].sort((a, b) => (b.domain ?? "").length - (a.domain ?? "").length);
  const seen = new Set<string>();
  return sorted.filter((c) => !seen.has(c.name) && seen.add(c.name)).map((c) => `${c.name}=${c.value}`).join("; ");
}

export async function platformCookieHeader(partition: string, platform: PlatformId): Promise<string> {
  return cookieHeader(await cookies(partition, COOKIE_DOMAIN[platform]));
}

/** 浏览器访问这个网址时会带的 Cookie（按域名、路径、Secure 过滤） */
export async function urlCookieHeader(partition: string, url: string): Promise<string> {
  return cookieHeader(await ports().partition.cookies(partition, { url }));
}

export function cookieValue(header: string, name: string): string | null {
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name + "=")) return trimmed.slice(name.length + 1);
  }
  return null;
}

/** `name=value; …` 拆成键值对（同名只留第一个） */
export function parseCookieHeader(header: string): Array<{ name: string; value: string }> {
  const text = header.trim().replace(/^cookie:\s*/i, "");
  const seen = new Set<string>();
  const result: Array<{ name: string; value: string }> = [];
  for (const part of text.split(/;|\n/)) {
    const trimmed = part.trim();
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const name = trimmed.slice(0, index).trim();
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({ name, value: trimmed.slice(index + 1).trim() });
  }
  return result;
}

/// 导入时照平台自己的写法放 Cookie：视频号网站写的是 channels.weixin.qq.com 不带域名的 Cookie。
/// 写成 .weixin.qq.com 的话，重新登录后新旧两份 sessionid 并存，旧的先发，网页登录会报「没有可登录的视频号」。
function importTarget(platform: PlatformId): { url: string; domain?: string } {
  if (platform === "channels") return { url: "https://channels.weixin.qq.com/" };
  const domain = COOKIE_DOMAIN[platform];
  return { url: `https://www.${domain}/`, domain: "." + domain };
}

/// 导出 JSON 里除了平台域名还收哪些域：YouTube 的登录 Cookie 在 .google.com 也有一份（Studio 二次验证跳 accounts.google.com）
const EXTRA_IMPORT_DOMAINS: Partial<Record<PlatformId, string[]>> = { youtube: ["google.com"] };

export interface ImportedCookie {
  name: string;
  value: string;
  /** 只有 JSON 导出才有；没有就按平台默认域写 */
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
}

const SAME_SITE = new Set(["unspecified", "no_restriction", "lax", "strict"]);

/**
 * 粘贴的 Cookie：`name=value; …` 串，或浏览器扩展（Cookie-Editor、EditThisCookie、Get cookies.txt 的 JSON）导出的
 * `[{ name, value, domain, path, hostOnly, httpOnly, expirationDate, sameSite }]`（也认 `{ cookies: [...] }`）。
 * JSON 里只留平台自己的域（platform 不传则不过滤）。
 */
export function parseCookieInput(text: string, platform?: PlatformId): ImportedCookie[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return parseCookieHeader(trimmed);
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const list = Array.isArray(json) ? json : (json as { cookies?: unknown })?.cookies;
  if (!Array.isArray(list)) return [];
  const domains = platform ? [COOKIE_DOMAIN[platform], ...(SESSION_COOKIE_DOMAINS[platform] ?? []), ...(EXTRA_IMPORT_DOMAINS[platform] ?? [])] : null;
  const result: ImportedCookie[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { name, value, domain, hostOnly, path, httpOnly, expirationDate, expires, sameSite } = item as Record<string, unknown>;
    if (typeof name !== "string" || !name || typeof value !== "string") continue;
    const host = typeof domain === "string" ? domain.trim().toLowerCase() : "";
    if (domains && host && !domains.some((d) => host.replace(/^\./, "") === d || host.endsWith("." + d))) continue;
    const expiry = Number(expirationDate ?? expires);
    const site = typeof sameSite === "string" ? sameSite.toLowerCase() : "";
    result.push({
      name, value,
      ...(host ? { domain: host } : {}),
      ...(hostOnly === true ? { hostOnly: true } : {}),
      ...(typeof path === "string" && path.startsWith("/") ? { path } : {}),
      ...(httpOnly === true ? { httpOnly: true } : {}),
      ...(Number.isFinite(expiry) && expiry > 0 ? { expirationDate: expiry } : {}),
      ...(SAME_SITE.has(site) ? { sameSite: site as ImportedCookie["sameSite"] } : site === "none" ? { sameSite: "no_restriction" as const } : {}),
    });
  }
  return result;
}

/** 一条导入的 Cookie 写进分区时的参数。`__Host-` 前缀的不能带 domain、path 必须是 / */
export function cookieSetDetails(cookie: ImportedCookie, platform: PlatformId, now = Date.now()): CookieSetDetails {
  const fallback = importTarget(platform);
  const host = cookie.domain?.replace(/^\./, "");
  const hostOnly = cookie.name.startsWith("__Host-") || cookie.hostOnly === true;
  const path = cookie.name.startsWith("__Host-") ? "/" : cookie.path ?? "/";
  const target = host
    ? { url: `https://${host}${path}`, ...(hostOnly ? {} : { domain: "." + host }) }
    : cookie.name.startsWith("__Host-") ? { url: fallback.url } : fallback;
  return {
    ...target, name: cookie.name, value: cookie.value, path, secure: true,
    httpOnly: cookie.httpOnly ?? false,
    expirationDate: cookie.expirationDate ?? now / 1000 + 30 * 24 * 3600,
    sameSite: cookie.sameSite ?? "no_restriction",
  };
}

/** 导入 Cookie：写进分区（没给过期时间的按 30 天）。抖音不建议导入（安全密钥不在 Cookie 里）。 */
export async function importCookies(partition: string, platform: PlatformId, text: string): Promise<number> {
  const list = parseCookieInput(text, platform);
  for (const cookie of list) await ports().partition.setCookie(partition, cookieSetDetails(cookie, platform));
  await ports().partition.flushCookies(partition);
  return list.length;
}

/** 把接口响应里换发的 Cookie 写回分区（闲鱼 _m_h5_tk 等） */
export async function applySetCookies(partition: string, url: string, setCookies: string[]): Promise<number> {
  let written = 0;
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(";");
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const details: CookieSetDetails = {
      url, name: pair.slice(0, index).trim(), value: pair.slice(index + 1).trim(), path: "/", secure: true,
    };
    for (const attribute of attributes) {
      const [rawKey, ...rest] = attribute.trim().split("=");
      const key = rawKey.toLowerCase();
      const value = rest.join("=");
      if (key === "domain") details.domain = value;
      else if (key === "path") details.path = value;
      else if (key === "max-age") details.expirationDate = Date.now() / 1000 + Number(value);
      else if (key === "expires") details.expirationDate = Date.parse(value) / 1000;
      else if (key === "httponly") details.httpOnly = true;
    }
    try {
      await ports().partition.setCookie(partition, details);
      written++;
    } catch {
      // 平台偶尔下发和 url 不匹配的域名，跳过
    }
  }
  return written;
}

/** 续登录前存下这几个域的 Cookie；登进来的不是这个号时用 putBackCookies 换回去 */
export async function saveCookies(partition: string, domains: string[]): Promise<Record<string, Cookie[]>> {
  const saved: Record<string, Cookie[]> = {};
  for (const domain of domains) saved[domain] = await cookies(partition, domain);
  return saved;
}

export async function putBackCookies(partition: string, saved: Record<string, Cookie[]>): Promise<void> {
  for (const [domain, before] of Object.entries(saved)) await restoreCookies(partition, domain, before);
}

/** 把分区里 domain 下的 Cookie 换回 before：before 里的写回，之后才出现的作废 */
export async function restoreCookies(partition: string, domain: string, before: Cookie[]): Promise<void> {
  const key = (c: Cookie) => `${c.name}|${c.domain}|${c.path}`;
  const kept = new Set(before.map(key));
  const target = (c: Cookie) => ({
    url: `https://${(c.domain ?? "").replace(/^\./, "")}${c.path ?? "/"}`,
    ...(c.hostOnly ? {} : { domain: c.domain }),
    name: c.name, path: c.path ?? "/", secure: c.secure ?? true, httpOnly: c.httpOnly ?? false,
    sameSite: c.sameSite as CookieSetDetails["sameSite"],
  });
  for (const c of await cookies(partition, domain)) {
    if (!kept.has(key(c))) await ports().partition.setCookie(partition, { ...target(c), value: "", expirationDate: 1 });
  }
  for (const c of before) await ports().partition.setCookie(partition, { ...target(c), value: c.value, expirationDate: c.expirationDate });
  await ports().partition.flushCookies(partition);
}

export async function clearPartition(partition: string): Promise<void> {
  await ports().partition.clear(partition);
}
