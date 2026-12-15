import type { Account } from "@shared/types";
import { cookies, cookieValue } from "../../browser/partition";
import { PlatformError, asArray, asRecord, count, https, isPlatformError, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// 微博（weibo.com）纯协议：Cookie 来自账号分区，带 X-XSRF-TOKEN 调 ajax 接口。
/// 会话 Cookie SUB 常写在 .sina.com.cn，按域拼 Cookie；发帖 / 删帖走 /ajax/statuses/*。

const HOST = "https://weibo.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const DOMAINS = ["weibo.com", "sina.com.cn", "weibo.cn"];

/** 几个域的 Cookie 拼成一串：同名时 `first` 那个域的优先，其余按 weibo.com、sina.com.cn、weibo.cn。
 *  三个域各有自己的 SUB，值不一样：请求 m.weibo.cn 要用 weibo.cn 的那个，否则被当成没登录 */
export function mergeCookies(jars: Record<string, { name: string; value: string }[]>, first: string): string {
  const order = [first, ...DOMAINS.filter((d) => d !== first)];
  const picked = new Map<string, string>();
  for (const domain of [...order].reverse()) {
    for (const cookie of jars[domain] ?? []) {
      if (cookie.value) picked.set(cookie.name, cookie.value);
    }
  }
  return [...picked.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

/** 按域取 Cookie，同名时 `first`（默认 weibo.com）优先 */
export async function weiboCookie(partition: string, first = "weibo.com"): Promise<string> {
  const jars: Record<string, { name: string; value: string }[]> = {};
  for (const domain of DOMAINS) jars[domain] = await cookies(partition, domain);
  return mergeCookies(jars, first);
}

function headers(cookie: string, options: { form?: boolean; xsrf?: string | null } = {}): Record<string, string> {
  return {
    "User-Agent": UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    Referer: HOST + "/",
    "X-Requested-With": "XMLHttpRequest",
    Cookie: cookie,
    ...(options.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    ...(options.xsrf ? { "X-XSRF-TOKEN": options.xsrf } : {}),
  };
}

function isLoginPage(text: string): boolean {
  return /passport\.weibo\.com|login\.sina|retcode=6102|登录已过期|请先登录/i.test(text);
}

async function call(cookie: string, url: string, init: RequestInit = {}): Promise<Record<string, any>> {
  const xsrf = cookieValue(cookie, "XSRF-TOKEN");
  const response = await fetch(url, {
    ...init,
    headers: { ...headers(cookie, { form: init.method === "POST", xsrf }), ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw PlatformError.network(); });
  const text = await response.text();
  if (response.status === 401 || response.status === 403) throw PlatformError.risk();
  if (isLoginPage(text)) throw PlatformError.loginRequired();
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(text);
  } catch {
    throw PlatformError.failed(`微博接口返回非 JSON（HTTP ${response.status}）`);
  }
  if (payload.ok === 0 && /登录|login/i.test(String(payload.message ?? payload.msg ?? ""))) throw PlatformError.loginRequired();
  return payload;
}

function form(data: Record<string, string | number>): string {
  return Object.entries(data).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join("&");
}

/** /ajax/feed/allGroups 没有 data 包裹，groups[].group[].uid 就是当前账号 */
export function uidFromGroups(payload: Record<string, any>): string | null {
  for (const group of asArray(payload.groups)) {
    for (const entry of asArray(asRecord(group).group)) {
      const uid = str(asRecord(entry).uid);
      if (uid) return uid;
    }
  }
  return null;
}

export function profileFromInfo(data: Record<string, any>): PlatformProfile | null {
  const user = asRecord(data.user);
  const uid = str(user.idstr ?? user.id);
  const nickname = str(user.screen_name);
  if (!uid || !nickname) return null;
  const total = asRecord(user.status_total_counter);
  return {
    uid,
    nickname,
    avatarUrl: https(str(user.avatar_large ?? user.profile_image_url)),
    handle: str(user.idstr ?? user.id),
    metrics: {
      followers: count(user.followers_count) ?? 0,
      following: count(user.friends_count) ?? 0,
      posts: count(user.statuses_count) ?? 0,
      likes_received: count(total.total_cnt ?? user.like_count) ?? 0,
    },
    extra: {},
  };
}

/** "Wed Nov 04 12:00:00 +0800 2026" 这类格式 Date.parse 不一定认，先拆 */
export function parseWeiboDate(value: unknown): number | null {
  const text = str(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) return parsed;
  const match = text.match(/^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4}) (\d{4})$/);
  if (!match) return null;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months.indexOf(match[1]);
  if (month < 0) return null;
  const iso = `${match[5]}-${String(month + 1).padStart(2, "0")}-${match[2].padStart(2, "0")}T${match[3]}${match[4].slice(0, 3)}:${match[4].slice(3)}`;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : null;
}

function plainText(value: unknown): string | null {
  const text = str(value);
  return text ? text.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim() || null : null;
}

export function postFrom(item: Record<string, any>): PlatformPost {
  const user = asRecord(item.user);
  const mid = str(item.idstr ?? item.mid) ?? "";
  const mblogid = str(item.mblogid);
  const uid = str(user.idstr ?? user.id);
  const visibleType = Number(asRecord(item.visible).type ?? 0);
  return {
    id: mid,
    type: asRecord(item.page_info).object_type === "video" ? "video" : "note",
    title: null,
    text: plainText(item.text_raw ?? item.text),
    coverUrl: https(str(asRecord(asArray(item.pic_ids)[0]).url)),
    url: mblogid ? `https://weibo.com/${uid ?? "u"}/${mblogid}` : mid ? `https://weibo.com/detail/${mid}` : null,
    visibility: visibleType === 1 ? "private" : visibleType === 6 ? "private" : "public",
    publishedAt: parseWeiboDate(item.created_at),
    metrics: {
      likes: count(item.attitudes_count) ?? 0,
      comments: count(item.comments_count) ?? 0,
      shares: count(item.reposts_count) ?? 0,
    },
    extra: mblogid ? { mblogid } : {},
  };
}

// MARK: - 适配器

const cookieOf = (account: Account) => weiboCookie(account.partition);

export async function identify(partition: string): Promise<PlatformProfile | null> {
  const cookie = await weiboCookie(partition);
  if (!cookieValue(cookie, "SUB")) return null;
  const groups = await call(cookie, `${HOST}/ajax/feed/allGroups`);
  const uid = uidFromGroups(groups);
  if (!uid) return null;
  return profile(partition, uid);
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return identify(account.partition);
}

async function profile(partition: string, uid: string): Promise<PlatformProfile | null> {
  const cookie = await weiboCookie(partition);
  const payload = await call(cookie, `${HOST}/ajax/profile/info?uid=${encodeURIComponent(uid)}`);
  return profileFromInfo(asRecord(payload.data));
}

export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const cookie = await cookieOf(account);
  const page = Math.max(1, Number(cursor ?? 1) || 1);
  const payload = await call(cookie, `${HOST}/ajax/statuses/mymblog?page=${page}&feature=0&uid=${encodeURIComponent(account.uid)}&count=20&_=${Date.now()}`);
  if (payload.ok === 0) throw PlatformError.failed(`微博列表返回：${payload.message ?? payload.msg ?? "未知错误"}`);
  const list = asArray(asRecord(payload.data).list).map((item) => postFrom(asRecord(item)));
  return { posts: list, nextCursor: list.length >= 20 ? String(page + 1) : null };
}

export async function publish(account: Account, input: { text: string; visible?: number }): Promise<{ mid: string | null; mblogid: string | null; url: string | null }> {
  const text = input.text.trim();
  if (!text) throw PlatformError.failed("正文不能为空");
  const cookie = await cookieOf(account);
  const visible = input.visible ?? 0;
  const payload = await call(cookie, `${HOST}/ajax/statuses/update`, {
    method: "POST",
    body: form({ content: text, visible, share_id: "", vote: "", media: "" }),
  });
  if (payload.ok !== 1) throw PlatformError.failed(`微博发布失败：${payload.message ?? payload.msg ?? "未知错误"}`);
  const data = asRecord(payload.data);
  const mid = str(data.idstr ?? data.id);
  const mblogid = str(data.mblogid);
  const uid = str(asRecord(data.user).idstr);
  return { mid, mblogid, url: mblogid && uid ? `https://weibo.com/${uid}/${mblogid}` : mid ? `https://weibo.com/detail/${mid}` : null };
}

export async function destroy(account: Account, mid: string): Promise<void> {
  const cookie = await cookieOf(account);
  const payload = await call(cookie, `${HOST}/ajax/statuses/destroy`, { method: "POST", body: form({ id: mid }) });
  if (payload.ok !== 1) throw PlatformError.failed(`微博删除失败：${payload.message ?? payload.msg ?? "未知错误"}`);
}

/** 搜到的一条别人的微博（实时搜索，从新到旧） */
export interface WeiboSearchHit {
  mid: string;
  url: string;
  author: string;
  uid: string;
  followers: number | null;
  text: string;
  publishedAt: string | null;
  comments: number | null;
  reposts: number | null;
  likes: number | null;
}

function hitText(value: unknown): string {
  return (str(value) ?? "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
    .trim();
}

export function searchHitFrom(mblog: Record<string, any>): WeiboSearchHit {
  const user = asRecord(mblog.user);
  const uid = str(user.id) ?? "";
  const mid = str(mblog.mid ?? mblog.id) ?? "";
  const bid = str(mblog.bid);
  const time = Date.parse(str(mblog.created_at) ?? "");
  return {
    mid,
    url: bid && uid ? `${HOST}/${uid}/${bid}` : `${HOST}/detail/${mid}`,
    author: str(user.screen_name) ?? "",
    uid,
    followers: count(user.followers_count),
    text: hitText(mblog.text),
    publishedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
    comments: count(mblog.comments_count),
    reposts: count(mblog.reposts_count),
    likes: count(mblog.attitudes_count),
  };
}

/** m.weibo.cn 搜索结果：卡片或卡片组里带 mblog 的才是微博 */
export function searchHits(payload: Record<string, any>): WeiboSearchHit[] {
  const cards = asArray(asRecord(payload.data).cards).flatMap((card) => {
    const group = asArray(asRecord(card).card_group);
    return group.length ? group : [card];
  });
  return cards.map((card) => asRecord(card).mblog).filter((m) => m && typeof m === "object").map((m) => searchHitFrom(m as Record<string, any>));
}

/// 实时搜索（m.weibo.cn 的 type=61，和 App 里「实时」一样从新到旧），用账号的 Cookie 搜
export async function search(account: Account, query: string, page = 1): Promise<WeiboSearchHit[]> {
  const q = query.trim();
  if (!q) throw PlatformError.failed("搜索词不能为空");
  const cookie = await weiboCookie(account.partition, "weibo.cn");
  const containerid = encodeURIComponent(`100103type=61&q=${q}&t=`);
  // 搜索走的是 m.weibo.cn，它要求重新登录不代表账号在 weibo.com 掉线：只报这次搜索失败，不把账号标成失效
  const payload = await call(cookie, `https://m.weibo.cn/api/container/getIndex?containerid=${containerid}&page_type=searchall&page=${page}`, {
    headers: { Referer: "https://m.weibo.cn/", "MWeibo-Pwa": "1" },
  }).catch((error) => {
    if (isPlatformError(error, "loginRequired")) throw PlatformError.failed("微博搜索（m.weibo.cn）要求重新登录，账号在 weibo.com 上不受影响；稍后再试，或在拍板里用这个账号打开一次 m.weibo.cn");
    throw error;
  });
  if (payload.ok !== 1 && !payload.data) throw PlatformError.failed(`微博搜索失败：${payload.msg ?? payload.message ?? "未知错误"}`);
  return searchHits(payload);
}

/// 在一条微博下评论（/ajax/comments/create），回评论的 id
export async function comment(account: Account, mid: string, text: string): Promise<{ commentId: string | null }> {
  const body = text.trim();
  if (!body) throw PlatformError.failed("评论不能为空");
  const cookie = await cookieOf(account);
  const payload = await call(cookie, `${HOST}/ajax/comments/create`, {
    method: "POST",
    body: form({ id: mid, comment: body, pic_id: "", is_repost: 0, comment_ori: 0, is_comment: 0 }),
  });
  if (payload.ok !== 1) throw PlatformError.failed(`微博评论失败：${payload.msg ?? payload.message ?? "未知错误"}`);
  return { commentId: str(payload.data?.idstr ?? payload.idstr ?? payload.data?.id) };
}
