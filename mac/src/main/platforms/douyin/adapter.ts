import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import { PlatformError, asArray, asRecord, metrics, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// 抖音适配器：所有请求都在账号自己的后台创作者页里用 XHR 发，页面安全 SDK（bdms / secsdk / ticket guard）
/// 现场补 a_bogus、msToken、x-secsdk-csrf-token、bd-ticket-guard-*。页面和登录是同一个分区，所以安全密钥对得上。
/// 页面自己请求里带的 x-tt-session-dtrait 由注入脚本记下，写请求照样带上。

const CREATOR_HOME = "https://creator.douyin.com/creator-micro/home";

/** 记录页面请求头里的 x-tt-session-dtrait（对照搬小音登录页 hook） */
export const DTRAIT_HOOK = `(function () {
  var KEY = 'x-tt-session-dtrait';
  function grab(name, value) { if (name && String(name).toLowerCase() === KEY && value) { window.__shizhenDtrait = String(value); } }
  var setHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) { grab(name, value); return setHeader.apply(this, arguments); };
  var fetch0 = window.fetch;
  window.fetch = function (input, init) {
    try { var h = init && init.headers; if (h) { if (typeof h.forEach === 'function') h.forEach(function (v, k) { grab(k, v); }); else Object.keys(h).forEach(function (k) { grab(k, h[k]); }); } } catch (e) {}
    return fetch0.apply(this, arguments);
  };
})();`;

const hooked = new WeakSet<PageHandle>();

export async function installHook(page: PageHandle) {
  if (hooked.has(page)) return;
  const pagePort = ports().page;
  if (!pagePort.isDebuggerAttached(page)) pagePort.attachDebugger(page, "1.3");
  await pagePort.sendDebuggerCommand(page, "Page.enable");
  // 注入脚本跟着这个调试会话走，会话一断就失效，所以不 detach
  await pagePort.sendDebuggerCommand(page, "Page.addScriptToEvaluateOnNewDocument", { source: DTRAIT_HOOK });
  hooked.add(page);
}

/** 确保后台页停在创作者站、安全 SDK 已就绪；跳到登录页 = 登录失效 */
export async function ensureCreatorPage(page: PageHandle, url = CREATOR_HOME): Promise<void> {
  await installHook(page);
  const current = ports().page.url(page);
  if (!current.startsWith("https://creator.douyin.com/") || url !== CREATOR_HOME) await ports().page.load(page, url);
  const ready = await ports().page.waitFor(page, "window.bdms && location.hostname === 'creator.douyin.com'", 15_000);
  if (await isLoginPage(page)) throw PlatformError.loginRequired();
  if (!ready) throw PlatformError.failed("抖音创作者页没有加载出来，请稍后重试");
}

async function isLoginPage(page: PageHandle): Promise<boolean> {
  try {
    return await ports().page.evaluateExpression(
      page, "/passport|login/.test(location.href) || Boolean(document.body && document.body.innerText.includes('扫码登录'))");
  } catch {
    return false;
  }
}

interface PageResponse {
  status: number;
  decision: string | null;
  text: string;
}

/** 在创作者页里发一个 XHR（相对路径，不带 a_bogus / msToken，由 SDK 加） */
export async function pageRequest(
  page: PageHandle, method: "GET" | "POST", path: string, body: string | null = null, contentType: string | null = null,
): Promise<Record<string, any>> {
  const response = await ports().page.evaluate<PageResponse>(page, `
    return await new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open(args.method, args.path, true);
      x.withCredentials = true;
      if (args.contentType) x.setRequestHeader('Content-Type', args.contentType);
      if (args.method === 'POST' && window.__shizhenDtrait) x.setRequestHeader('x-tt-session-dtrait', window.__shizhenDtrait);
      x.timeout = 30000;
      x.onload = () => resolve({ status: x.status, decision: x.getResponseHeader('x-tt-verify-passport-decision'), text: x.responseText });
      x.onerror = () => resolve({ status: 0, decision: null, text: '' });
      x.ontimeout = () => resolve({ status: -1, decision: null, text: '' });
      x.send(args.body);
    });
  `, { method, path, body, contentType });
  return classify(response, path);
}

/** 对照 Swift DouyinAPI.send：403 / 身份验证头 = 风控；status_code 8 或文案带「登录」= 登录失效 */
export function classify(response: PageResponse, path: string): Record<string, any> {
  if (response.status === 0) throw PlatformError.network();
  if (response.status === -1) throw PlatformError.network("抖音接口超时");
  if (response.status === 403) throw PlatformError.risk();
  if (response.decision) throw PlatformError.risk();
  let json: Record<string, any>;
  try {
    json = JSON.parse(response.text);
  } catch {
    throw PlatformError.failed(`抖音接口返回异常（HTTP ${response.status}，${path.split("?")[0]}）`);
  }
  const status = typeof json.status_code === "number" ? json.status_code : 0;
  if (status !== 0) {
    const message = str(json.status_msg) ?? str(json.message) ?? "";
    if (status === 8 || message.includes("登录")) throw PlatformError.loginRequired();
    throw PlatformError.failed(message || `抖音接口请求失败（${status}）`);
  }
  return json;
}

export const query = (params: Record<string, string | number>) =>
  Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

/** 写请求的浏览器画像参数（对照 creatorWrite），msToken / a_bogus 由 SDK 补 */
export const WRITE_PARAMS = {
  aid: 1128, support_h265: 1, timezone_name: "Asia/Shanghai", device_platform: "web", cookie_enabled: "true",
  screen_width: 1920, screen_height: 1080, browser_language: "zh-CN", browser_platform: "MacIntel",
  browser_name: "Mozilla", browser_online: "true",
};

// MARK: - 解析（纯函数）

function imageURL(value: unknown): string | null {
  if (typeof value === "string") return value.startsWith("//") ? "https:" + value : value.startsWith("http") ? value : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = imageURL(item);
      if (url) return url;
    }
    return null;
  }
  if (value && typeof value === "object") {
    const map = value as Record<string, unknown>;
    return imageURL(map.url_list ?? map.urlList ?? map.url ?? map.uri);
  }
  return null;
}

/** 用户资料 → 统一结构（创作者站 user/info 是下划线，#RENDER_DATA 是驼峰，两套都认） */
export function profileFrom(info: Record<string, any>): PlatformProfile | null {
  const first = (...keys: string[]) => {
    for (const key of keys) {
      const value = info[key];
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return undefined;
  };
  const uid = str(first("uid", "userId", "user_id"));
  if (!uid || uid === "0") return null;
  const secUid = str(first("secUid", "sec_uid"));
  return {
    uid,
    nickname: str(first("nickname")) ?? "未命名账号",
    avatarUrl: imageURL(first("avatar300Url", "avatarUrl", "avatar_300x300", "avatar_larger", "avatarLarger", "avatar_medium", "avatar_thumb", "avatarThumb")),
    handle: str(first("uniqueId", "unique_id", "shortId", "short_id")),
    metrics: metrics([
      ["followers", first("followerCount", "follower_count", "mplatformFollowersCount", "mplatform_followers_count")],
      ["following", first("followingCount", "following_count")],
      ["likes_received", first("totalFavorited", "total_favorited")],
      ["posts", first("awemeCount", "aweme_count")],
    ]),
    extra: secUid ? { secUid } : {},
  };
}

function firstURL(value: unknown): string | null {
  if (typeof value === "string") return value.startsWith("http") ? value : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = firstURL(item);
      if (url) return url;
    }
    return null;
  }
  if (value && typeof value === "object") {
    const map = value as Record<string, unknown>;
    return firstURL(map.url_list ?? map.url);
  }
  return null;
}

/** work_list 的一条作品 → 统一结构 */
export function postFrom(item: Record<string, any>): PlatformPost | null {
  const stats = asRecord(item.statistics);
  const id = str(stats.aweme_id ?? item.aweme_id ?? item.item_id);
  if (!id) return null;
  const status = asRecord(item.status);
  const created = typeof item.create_time === "number" ? item.create_time : 0;
  return {
    id,
    type: Array.isArray(item.images) ? "image" : "video",
    title: str(item.desc ?? item.item_title),
    text: str(item.desc),
    coverUrl: firstURL(item.Cover) ?? firstURL(asRecord(item.video).cover) ?? firstURL(asArray(item.images)[0]),
    url: `https://www.douyin.com/video/${id}`,
    visibility: status.is_private === true || status.self_see === true ? "private" : "public",
    publishedAt: created > 0 ? created * 1000 : null,
    metrics: metrics([
      ["views", stats.play_count], ["likes", stats.digg_count], ["comments", stats.comment_count],
      ["shares", stats.share_count], ["collects", stats.collect_count],
    ]),
    extra: {},
  };
}

/** work_list 的整页 → 统一结构；完播率在同一次返回的 items[] 里，按发布时间对上（items 的 id 是会丢精度的数字） */
export function postsFrom(json: Record<string, any>): PlatformPost[] {
  const items = asArray(json.items).map(asRecord);
  return asArray(json.aweme_list)
    .map((raw) => {
      const post = postFrom(asRecord(raw));
      if (!post) return null;
      const created = asRecord(raw).create_time;
      const m = items.find((i) => i.create_time === created)?.metrics;
      const rate = Number(asRecord(m).completion_rate);
      if (m && Number.isFinite(rate)) post.metrics.completionRate = rate;
      return post;
    })
    .filter((p): p is PlatformPost => p !== null);
}

/** 数据中心指标名 → App 指标键 */
export const OVERVIEW_METRIC_KEYS: Record<string, string> = {
  play_cnt: "daily_views", digg_cnt: "daily_likes", comment_cnt: "daily_comments", share_count: "daily_shares",
  publish_cnt: "daily_posts", net_fans_cnt: "net_followers", cancel_fans_cnt: "lost_followers",
  homepage_view_cnt: "homepage_visits", cover_click_ratio: "cover_click_rate", completion_rate_5s: "completion_rate_5s",
  bounce_rate_2s: "bounce_rate_2s", avg_view_second: "avg_view_seconds", total_fans_cnt: "followers",
};

/** overview/dashboard 的 metrics[] → 按天的指标。日期 20260924 → 2026-09-24；带 % 的文本除以 100 */
export function metricHistoryFrom(json: Record<string, any>): Record<string, Record<string, number>> {
  const result: Record<string, Record<string, number>> = {};
  for (const metric of asArray(json.metrics)) {
    const key = OVERVIEW_METRIC_KEYS[str(metric.english_metric_name) ?? ""];
    if (!key) continue;
    for (const trend of asArray(metric.trends)) {
      const raw = str(trend.date_time);
      const value = number(trend.value);
      if (!raw || raw.length !== 8 || value === null) continue;
      const day = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`;
      (result[day] ??= {})[key] = value;
    }
  }
  return result;
}

function number(value: unknown): number | null {
  if (typeof value === "number") return value;
  const text = str(value);
  if (!text || text === "-") return null;
  if (text.endsWith("%")) {
    const n = Number(text.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : null;
  }
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// MARK: - 接口

export function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return ports().page.withWorker(account, async page => {
    await ensureCreatorPage(page);
    return profileFromPage(page);
  });
}

export async function profileFromPage(page: PageHandle): Promise<PlatformProfile | null> {
  const json = await pageRequest(page, "GET", "/web/api/media/user/info/");
  return profileFrom(asRecord(json.user));
}

export function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  return ports().page.withWorker(account, async page => {
    await ensureCreatorPage(page);
    const current = Number(cursor ?? "0") || 0;
    const json = await pageRequest(page, "GET", "/janus/douyin/creator/pc/work_list?" + query({
      status: 0, count: 20, max_cursor: current, scene: "star_atlas", device_platform: "android", aid: 1128,
    }));
    const items = asArray(json.aweme_list);
    const hasMore = json.has_more === true || json.has_more === 1;
    const next = typeof json.max_cursor === "number" ? json.max_cursor : 0;
    return {
      posts: postsFrom(json),
      // 游标没前进也当结束，防止接口异常时死循环
      nextCursor: hasMore && items.length > 0 && next !== current ? String(next) : null,
    };
  });
}

export function fetchMetricHistory(account: Account): Promise<Record<string, Record<string, number>>> {
  return ports().page.withWorker(account, async page => {
    await ensureCreatorPage(page);
    const json = await pageRequest(page, "POST", "/janus/douyin/creator/data/overview/dashboard", '{"recent_days":30}', "application/json");
    return metricHistoryFrom(json);
  });
}

export function setVisibility(account: Account, awemeId: string, isPrivate: boolean): Promise<void> {
  return ports().page.withWorker(account, async page => {
    await ensureCreatorPage(page, "https://creator.douyin.com/creator-micro/content/manage");
    await pageRequest(page, "POST", "/web/api/media/aweme/update/?" + query(WRITE_PARAMS),
      `item_id=${encodeURIComponent(awemeId)}&visibility_type=${isPrivate ? 1 : 0}`,
      "application/x-www-form-urlencoded; charset=UTF-8");
  });
}

export function deletePost(account: Account, awemeId: string): Promise<void> {
  const id = awemeId.trim();
  if (!id) return Promise.reject(PlatformError.failed("作品 ID 为空"));
  return ports().page.withWorker(account, async page => {
    await ensureCreatorPage(page, "https://creator.douyin.com/creator-micro/content/manage");
    await pageRequest(page, "POST", "/web/api/media/aweme/delete/?" + query(WRITE_PARAMS),
      `item_id=${encodeURIComponent(id)}`, "application/x-www-form-urlencoded; charset=UTF-8");
  });
}

/** 登录窗口：创作者站扫码后，用页面里的用户接口认人 */
export const CURRENT_USER_SCRIPT = `
  if (location.hostname !== 'creator.douyin.com' || /login|passport/.test(location.href)) return null;
  try {
    const r = await fetch('/web/api/media/user/info/', { credentials: 'include' });
    const j = await r.json();
    return j && j.status_code === 0 && j.user && j.user.uid ? j.user : null;
  } catch (_) { return null; }
`;
