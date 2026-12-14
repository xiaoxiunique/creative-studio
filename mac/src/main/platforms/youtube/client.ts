import { createHash } from "node:crypto";
import { Agent, fetch, type Response } from "undici";
import type { Account } from "@shared/types";
import { USER_AGENT, applySetCookies, cookieValue, platformCookieHeader, urlCookieHeader } from "../../browser/partition";
import { PlatformError, asArray, asRecord, count, https, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// YouTube 纯协议（认人、列视频）：Cookie 来自账号分区（youtube.com 上的 SID / SAPISID …），不开浏览器。
/// 1. GET studio.youtube.com/：常先经 accounts.google.com 换一份登录 Cookie 再回来（见 studioRedirect），停在 Google 登录页就是没登录；登录了页面里 ytcfg.set({...}) 带着
///    INNERTUBE_API_KEY、INNERTUBE_CONTEXT（client 名 / 版本）、CHANNEL_ID（当前频道）、DELEGATED_SESSION_ID（品牌账号）、SESSION_INDEX。
/// 2. POST studio.youtube.com/youtubei/v1/creator/get_creator_channels（频道名、@handle、头像、订阅 / 视频 / 观看数）
///    和 creator/list_creator_videos（视频列表，pageToken 翻页），都是 Studio 网页自己调的内部接口。
///    鉴权头 Authorization: SAPISIDHASH <秒>_<sha1("<秒> <SAPISID> https://studio.youtube.com")>（另附 1P / 3P 两种），
///    X-Goog-AuthUser = SESSION_INDEX，品牌账号再带 X-Goog-PageId；context.user.delegationContext 指明以频道所有者身份。
/// 响应里换发的 Cookie（SIDCC 等）写回分区。发视频走 Studio 网页（见 publish.ts）。

const STUDIO = "https://studio.youtube.com";
/// Studio 的响应头常超过 Node 默认的 16 KB 上限（UND_ERR_HEADERS_OVERFLOW），放宽到 256 KB
const dispatcher = new Agent({ maxHeaderSize: 256 * 1024 });
const PAGE_SIZE = 30;

export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

/** SAPISIDHASH 鉴权头：没有 SAPISID（及 __Secure-3PAPISID）返回 null */
export function sapisidHash(cookie: string, origin: string, now = Date.now()): string | null {
  const seconds = Math.floor(now / 1000);
  const sign = (value: string) => `${seconds}_${sha1(`${seconds} ${value} ${origin}`)}`;
  const sapisid = cookieValue(cookie, "SAPISID") ?? cookieValue(cookie, "__Secure-3PAPISID");
  if (!sapisid) return null;
  const parts = [`SAPISIDHASH ${sign(sapisid)}`];
  const first = cookieValue(cookie, "__Secure-1PAPISID");
  if (first) parts.push(`SAPISID1PHASH ${sign(first)}`);
  const third = cookieValue(cookie, "__Secure-3PAPISID");
  if (third) parts.push(`SAPISID3PHASH ${sign(third)}`);
  return parts.join(" ");
}

/** text[start] 是 `{`：取出配对的 JSON 对象文本（跳过字符串里的括号） */
function objectAt(text: string, start: number): string | null {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export interface StudioConfig {
  apiKey: string;
  /** Studio 当前选中的频道；没有频道的 Google 账号为 null */
  channelId: string | null;
  context: Record<string, any>;
  delegatedSessionId: string | null;
  sessionIndex: string;
}

/** Studio 页面 HTML 里所有 ytcfg.set({...}) 合起来；没登录（LOGGED_IN false / 没有 API key）返回 null */
export function studioConfigFrom(html: string): StudioConfig | null {
  const data: Record<string, any> = {};
  for (let index = html.indexOf("ytcfg.set({"); index >= 0; index = html.indexOf("ytcfg.set({", index + 1)) {
    const json = objectAt(html, index + "ytcfg.set(".length);
    if (!json) continue;
    try {
      Object.assign(data, JSON.parse(json));
    } catch {
      // 个别 ytcfg.set 不是纯 JSON，跳过
    }
  }
  const apiKey = str(data.INNERTUBE_API_KEY);
  if (!apiKey || data.LOGGED_IN === false) return null;
  return {
    apiKey,
    channelId: str(data.CHANNEL_ID),
    context: asRecord(data.INNERTUBE_CONTEXT),
    delegatedSessionId: str(data.DELEGATED_SESSION_ID),
    sessionIndex: str(data.SESSION_INDEX) ?? "0",
  };
}

interface Session {
  partition: string;
  cookie: string;
  config: StudioConfig;
}

async function writeBack(partition: string, url: string, response: Response) {
  const lines = response.headers.getSetCookie?.() ?? [];
  if (lines.length) await applySetCookies(partition, url, lines).catch(() => 0);
}

/**
 * Studio 首页跳转的下一步。youtube.com 上的登录 Cookie 会过期，Studio 先跳 accounts.google.com/ServiceLogin?passive=true
 * → accounts.youtube.com/accounts/SetSID → www.youtube.com/signin 换一份新的再回来，这一串要跟着走；
 * 跳到 Google 的其他页面（输账号、会话已结束）才是没登录。
 */
export function studioRedirect(from: string, location: string): { follow: string } | "login" {
  const next = new URL(location, from);
  if (next.hostname === "accounts.google.com") {
    return next.pathname === "/ServiceLogin" && next.searchParams.get("passive") ? { follow: next.toString() } : "login";
  }
  if (next.hostname !== "youtube.com" && !next.hostname.endsWith(".youtube.com")) {
    throw PlatformError.failed(`YouTube Studio 跳到了 ${next.hostname}`);
  }
  if (/create_channel|channel_switcher/.test(next.pathname + next.search)) {
    throw PlatformError.failed("这个 Google 账号还没有 YouTube 频道，请先在 youtube.com 创建频道");
  }
  return { follow: next.toString() };
}

/** 打开 Studio 首页读 ytcfg；登录失效（停在 Google 登录页，或没有 SAPISID）返回 null */
async function studioSession(partition: string): Promise<Session | null> {
  const cookie = await platformCookieHeader(partition, "youtube");
  if (!cookieValue(cookie, "SAPISID") && !cookieValue(cookie, "__Secure-3PAPISID")) return null;
  let url = `${STUDIO}/`;
  for (let hop = 0; hop < 8; hop++) {
    const response = await fetch(url, {
      dispatcher,
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: "text/html", "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8", Cookie: await urlCookieHeader(partition, url) },
      signal: AbortSignal.timeout(30_000),
    }).catch(() => { throw PlatformError.network(); });
    await writeBack(partition, url, response);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = studioRedirect(url, location);
      if (next === "login") return null;
      url = next.follow;
      continue;
    }
    if (response.status === 429) throw new PlatformError("rateLimited");
    if (!response.ok) throw PlatformError.failed(`打开 YouTube Studio 返回 HTTP ${response.status}`);
    if (new URL(url).hostname !== "studio.youtube.com") return null;
    const config = studioConfigFrom(await response.text());
    if (!config) return null;
    return { partition, cookie: await platformCookieHeader(partition, "youtube"), config };
  }
  throw PlatformError.failed("YouTube Studio 重定向次数过多");
}

/** context 加上「以这个频道所有者身份」；品牌账号带 onBehalfOfUser */
export function studioContext(config: StudioConfig, channelId: string): Record<string, any> {
  const user = asRecord(config.context.user);
  return {
    ...config.context,
    user: {
      ...user,
      ...(config.delegatedSessionId ? { onBehalfOfUser: config.delegatedSessionId } : {}),
      delegationContext: { externalChannelId: channelId, roleType: { channelRoleType: "CREATOR_CHANNEL_ROLE_TYPE_OWNER" } },
      serializedDelegationContext: "",
    },
  };
}

/** innertube 错误体 { error: { code, message, status } } → PlatformError */
export function apiError(status: number, payload: Record<string, any>, what: string): PlatformError {
  const error = asRecord(payload.error);
  const code = count(error.code) ?? status;
  const message = str(error.message) ?? `HTTP ${status}`;
  if (code === 401 || error.status === "UNAUTHENTICATED") return PlatformError.loginRequired();
  if (code === 429 || error.status === "RESOURCE_EXHAUSTED") return new PlatformError("rateLimited", `YouTube 提示请求太频繁：${message}`);
  return PlatformError.failed(`${what}失败：${message}`);
}

async function studioApi(session: Session, endpoint: string, channelId: string, body: Record<string, unknown>, what: string) {
  const { config, cookie } = session;
  const authorization = sapisidHash(cookie, STUDIO);
  if (!authorization) throw PlatformError.loginRequired();
  const client = asRecord(config.context.client);
  const url = `${STUDIO}/youtubei/v1/${endpoint}?alt=json&key=${encodeURIComponent(config.apiKey)}`;
  const response = await fetch(url, {
    dispatcher,
    method: "POST",
    body: JSON.stringify({ context: studioContext(config, channelId), ...body }),
    headers: {
      "User-Agent": USER_AGENT, "Content-Type": "application/json", Accept: "application/json",
      Origin: STUDIO, "X-Origin": STUDIO, Referer: `${STUDIO}/`, Cookie: cookie, Authorization: authorization,
      "X-Goog-AuthUser": config.sessionIndex,
      ...(config.delegatedSessionId ? { "X-Goog-PageId": config.delegatedSessionId } : {}),
      ...(str(client.clientName) ? { "X-YouTube-Client-Name": String(client.clientName) } : {}),
      ...(str(client.clientVersion) ? { "X-YouTube-Client-Version": String(client.clientVersion) } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw PlatformError.network(); });
  await writeBack(session.partition, url, response);
  let payload: Record<string, any>;
  try {
    payload = (await response.json()) as Record<string, any>;
  } catch {
    throw PlatformError.failed(`${what}返回非 JSON（HTTP ${response.status}）`);
  }
  if (!response.ok || payload.error) throw apiError(response.status, payload, what);
  return payload;
}

// MARK: - 解析

/** thumbnailDetails.thumbnails 里最大的一张 */
function largestThumbnail(details: unknown): string | null {
  const list = asArray(asRecord(details).thumbnails).map(asRecord);
  const best = [...list].sort((a, b) => (count(b.width) ?? 0) - (count(a.width) ?? 0))[0];
  return https(str(best?.url));
}

/** get_creator_channels 的 channels[0] → 账号资料 */
export function profileFromChannel(channel: Record<string, any>): PlatformProfile | null {
  const channelId = str(channel.channelId);
  if (!channelId) return null;
  const metric = asRecord(channel.metric);
  const handle = str(channel.channelHandle);
  return {
    uid: channelId,
    nickname: str(channel.title) ?? handle ?? channelId,
    avatarUrl: largestThumbnail(channel.thumbnailDetails),
    handle: handle ? (handle.startsWith("@") ? handle : `@${handle}`) : null,
    metrics: {
      ...(count(metric.subscriberCount) !== null ? { followers: count(metric.subscriberCount)! } : {}),
      ...(count(metric.videoCount) !== null ? { posts: count(metric.videoCount)! } : {}),
      ...(count(metric.totalVideoViewCount) !== null ? { views: count(metric.totalVideoViewCount)! } : {}),
    },
    extra: { channelId },
  };
}

const PRIVACY: Record<string, PlatformPost["visibility"]> = {
  VIDEO_PRIVACY_PUBLIC: "public", VIDEO_PRIVACY_UNLISTED: "unlisted", VIDEO_PRIVACY_PRIVATE: "private",
};

/** list_creator_videos 的一项 → 作品 */
export function postFrom(video: Record<string, any>): PlatformPost {
  const id = str(video.videoId) ?? "";
  const metrics = asRecord(video.metrics);
  const seconds = count(video.timePublishedSeconds) || count(video.timeCreatedSeconds);
  const extra: Record<string, string> = {};
  for (const key of ["status", "draftStatus", "lengthSeconds"]) {
    const value = str(video[key]);
    if (value) extra[key] = value;
  }
  return {
    id,
    type: "video",
    title: str(video.title),
    text: str(video.description),
    coverUrl: largestThumbnail(video.thumbnailDetails) ?? (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null),
    url: id ? watchUrl(id) : null,
    visibility: PRIVACY[str(video.privacy) ?? ""] ?? null,
    publishedAt: seconds ? seconds * 1000 : null,
    metrics: {
      views: count(metrics.viewCount) ?? 0,
      likes: count(metrics.likeCount) ?? 0,
      comments: count(metrics.commentCount) ?? 0,
    },
    extra,
  };
}

/** list_creator_videos 请求体：这个频道上传的视频，按显示时间从新到旧 */
export function listVideosBody(channelId: string, pageToken: string | null) {
  return {
    filter: { and: { operands: [{ channelIdIs: { value: channelId } }, { videoOriginIs: { value: "VIDEO_ORIGIN_UPLOAD" } }] } },
    order: "VIDEO_ORDER_DISPLAY_TIME_DESC",
    pageSize: PAGE_SIZE,
    ...(pageToken ? { pageToken } : {}),
    mask: {
      channelId: true, videoId: true, title: true, description: true, privacy: true, status: true, draftStatus: true,
      lengthSeconds: true, timeCreatedSeconds: true, timePublishedSeconds: true,
      thumbnailDetails: { all: true }, metrics: { all: true },
    },
  };
}

// MARK: - 适配器

async function channelProfile(session: Session, channelId: string): Promise<PlatformProfile | null> {
  const data = await studioApi(session, "creator/get_creator_channels", channelId, {
    channelIds: [channelId],
    mask: { channelId: true, title: true, channelHandle: true, thumbnailDetails: { all: true }, metric: { all: true } },
  }, "读取 YouTube 频道");
  return profileFromChannel(asRecord(asArray(data.channels)[0]));
}

/** 登录窗口 / 导入：认出分区里登录的 Google 账号在 Studio 当前选中的频道 */
export async function identify(partition: string): Promise<PlatformProfile | null> {
  const session = await studioSession(partition);
  if (!session?.config.channelId) return null;
  return channelProfile(session, session.config.channelId);
}

async function accountSession(account: Account): Promise<Session> {
  const session = await studioSession(account.partition);
  if (!session) throw PlatformError.loginRequired();
  return session;
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  const profile = await channelProfile(await accountSession(account), account.uid);
  if (!profile) throw PlatformError.failed("YouTube 没有返回这个频道（可能已不在这个 Google 账号下）");
  return profile;
}

export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const session = await accountSession(account);
  const data = await studioApi(session, "creator/list_creator_videos", account.uid, listVideosBody(account.uid, cursor), "读取 YouTube 视频");
  return { posts: asArray(data.videos).map((video) => postFrom(asRecord(video))), nextCursor: str(data.nextPageToken) };
}
