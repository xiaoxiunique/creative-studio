import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { Account } from "@shared/types";
import { cookieValue, platformCookieHeader } from "../../browser/partition";
import { PlatformError, asArray, asRecord, count, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";
import { sig3 } from "./sig3";

/// 快手创作者中心（cp.kuaishou.com）纯协议：Cookie 来自账号分区，
/// 读作品走 /rest/cp/creator/comment/photoList（__NS_sig3），发视频走
/// pre → 二进制上传 → finish（sig3）→ submit（实测免签）；不需要浏览器。

const BASE = "https://cp.kuaishou.com";
const SID = "kuaishou.web.cp.api";
const PH_KEY = `${SID}_ph`;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const compact = (value: unknown) => JSON.stringify(value);

function headers(cookie: string, referer: string): Record<string, string> {
  return {
    "User-Agent": UA, Accept: "application/json", Origin: BASE, Referer: referer,
    "Content-Type": "application/json;charset=UTF-8", Cookie: cookie,
  };
}

async function cpPost(
  cookie: string, path: string, body: Record<string, unknown> = {}, sign = true,
  referer = `${BASE}/article/comment`,
): Promise<Record<string, any>> {
  const ph = cookieValue(cookie, PH_KEY);
  if (!ph) throw PlatformError.loginRequired();
  const payload = { ...body, [PH_KEY]: ph };
  const raw = compact(payload);
  const url = BASE + path + (sign ? `${path.includes("?") ? "&" : "?"}__NS_sig3=${await sig3(raw)}` : "");
  const response = await fetch(url, { method: "POST", body: raw, headers: headers(cookie, referer), signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  let data: Record<string, any>;
  try {
    data = await response.json();
  } catch {
    throw PlatformError.failed(`快手接口返回非 JSON（HTTP ${response.status}）`);
  }
  const result = Number(data.result);
  if (result === 109) throw PlatformError.loginRequired();
  if (result === 500002) throw PlatformError.failed(`快手签名校验失败：${data.message ?? "SIGN_ERROR"}`);
  if (result !== 1) throw PlatformError.failed(`快手接口失败：${data.message ?? data.error_msg ?? `result=${data.result ?? "无"}`}`);
  return data;
}

const cookieOf = (account: Account) => platformCookieHeader(account.partition, "kuaishou");

function uidOf(cookie: string): string | null {
  return cookieValue(cookie, "userId") ?? cookieValue(cookie, "bUserId");
}

// MARK: - 解析

function millis(value: unknown): number | null {
  const number = count(value);
  if (number === null) return null;
  return number < 10_000_000_000 ? number * 1000 : number;
}

export function postFrom(item: Record<string, any>): PlatformPost {
  const photoId = str(item.photoId ?? item.workId ?? item.id) ?? "";
  const duration = count(item.duration);
  return {
    id: photoId,
    type: duration && duration > 0 ? "video" : "image",
    title: null,
    text: str(item.title ?? item.caption),
    coverUrl: str(item.coverUrl ?? item.cover ?? item.coverUrlV2),
    url: photoId ? `https://www.kuaishou.com/short-video/${photoId}` : null,
    visibility: item.photoStatus === 1 ? "private" : item.photoStatus === 3 ? "private" : "public",
    publishedAt: millis(item.uploadTime ?? item.createTime ?? item.publishTime),
    metrics: {
      views: count(item.playCount ?? item.viewCount) ?? 0,
      likes: count(item.likeCount) ?? 0,
      comments: count(item.commentCount) ?? 0,
    },
    extra: {},
  };
}

export function profileFromHome(data: Record<string, any>, uid: string): PlatformProfile {
  // home/userInfo 放在 coreUserInfo 里
  const user = asRecord(data.coreUserInfo ?? data.user ?? data.userInfo ?? data);
  const nickname = str(user.userName ?? user.nickname ?? user.name) ?? `快手用户 ${uid}`;
  return {
    uid,
    nickname,
    avatarUrl: str(user.headUrl ?? user.avatar ?? user.avatarUrl),
    handle: str(user.userName ?? user.nickname) ?? uid,
    metrics: {
      followers: count(user.fans ?? user.fansNum ?? user.followerCount ?? user.fansCount) ?? 0,
      following: count(user.follows ?? user.followingCount) ?? 0,
      posts: count(user.photoCount ?? user.postCount) ?? 0,
      likes_received: count(user.liked ?? user.likeCount ?? user.totalLikeCount) ?? 0,
    },
    extra: { userId: uid },
  };
}

// MARK: - 适配器

async function photoPage(cookie: string, cursor: string): Promise<{ posts: PlatformPost[]; cursor: string | null; raw: Record<string, any> }> {
  const payload = await cpPost(cookie, "/rest/cp/creator/comment/photoList", { pcursor: cursor });
  const data = asRecord(payload.data);
  const posts = asArray(data.photoList).map((item) => postFrom(asRecord(item)));
  const next = str(data.pcursor);
  return { posts, cursor: next && next !== "no_more" ? next : null, raw: payload };
}

export async function identify(partition: string): Promise<PlatformProfile | null> {
  const cookie = await platformCookieHeader(partition, "kuaishou");
  const uid = uidOf(cookie);
  if (!uid || !cookieValue(cookie, SID + "_st")) return null;
  let home: Record<string, any> = {};
  try {
    // 昵称、头像、粉丝在创作者中心首页的 userInfo 里（comment/home 不带这些）
    home = asRecord((await cpPost(cookie, "/rest/cp/creator/pc/home/userInfo", {}, true, `${BASE}/profile`)).data);
  } catch {
    // home 接口不是登录态的唯一依据，作品列表能拉通就行
  }
  const profile = profileFromHome(home, uid);
  const page = await photoPage(cookie, "");
  const total = count(asRecord(page.raw.data).total);
  if (!profile.metrics.posts) profile.metrics.posts = total ?? page.posts.length;
  return profile;
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return identify(account.partition);
}

export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const page = await photoPage(await cookieOf(account), cursor ?? "");
  return { posts: page.posts, nextCursor: page.cursor };
}

// MARK: - 发视频

export interface KuaishouDraft {
  video: string;
  caption: string;
  visibility: "public" | "private" | "friends";
  publishAt: number | null;
  dryRun: boolean;
}

const PHOTO_STATUS: Record<KuaishouDraft["visibility"], number> = { public: 1, private: 2, friends: 4 };

/** 上传地址：参数名和网页的上传器一样转成下划线（它把 uploadToken 之类转成 upload_token），驼峰的分片接口回 400 */
export function uploadUrls(endpoint: string, token: string) {
  const base = `${endpoint.startsWith("http") ? endpoint : `https://${endpoint}`}/api/upload`;
  const t = `upload_token=${encodeURIComponent(token)}`;
  return {
    whole: `${base}?${t}`,
    fragment: (id: number) => `${base}/fragment?${t}&fragment_id=${id}`,
    complete: (count: number) => `${base}/complete?${t}&fragment_count=${count}`,
  };
}

async function uploadBinary(endpoint: string, token: string, file: string): Promise<void> {
  const data = readFileSync(file);
  const urls = uploadUrls(endpoint, token);
  if (data.length <= 8 * 1024 * 1024) {
    const response = await fetch(urls.whole, {
      method: "POST", body: data, headers: { "Content-Type": "application/octet-stream" }, signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!response.ok) throw PlatformError.failed(`快手视频上传失败（HTTP ${response.status}）`);
    const body = await response.json().catch(() => ({}));
    if (body.result !== undefined && Number(body.result) !== 1) throw PlatformError.failed(`快手视频上传失败：${body.message ?? body.result}`);
    return;
  }
  const chunkSize = 4 * 1024 * 1024;
  let fragment = 0;
  for (let offset = 0; offset < data.length; offset += chunkSize, fragment++) {
    const chunk = data.subarray(offset, Math.min(offset + chunkSize, data.length));
    const response = await fetch(urls.fragment(fragment), {
      method: "POST", body: chunk,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": `bytes ${offset}-${offset + chunk.length - 1}/${data.length}`,
      },
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!response.ok) throw PlatformError.failed(`快手视频分片 ${fragment} 上传失败（HTTP ${response.status}）`);
  }
  const response = await fetch(urls.complete(fragment), { method: "POST", signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw PlatformError.failed(`快手视频上传收尾失败（HTTP ${response.status}）`);
}

export async function publish(account: Account, draft: KuaishouDraft): Promise<{ dryRun?: boolean; workId: string | null }> {
  const size = statSync(draft.video).size;
  if (!size) throw PlatformError.failed("视频文件是空的");
  if (draft.dryRun) return { dryRun: true, workId: null };
  const cookie = await cookieOf(account);
  const publishPage = `${BASE}/article/publish/video`;
  const pre = asRecord((await cpPost(cookie, "/rest/cp/works/v2/video/pc/upload/pre", { uploadType: 1 }, true, publishPage)).data);
  const token = str(pre.token ?? pre.uploadToken);
  const endpoints = asArray(pre.endPoints).map(String);
  const fileId = str(pre.fileId);
  if (!token || endpoints.length === 0) throw PlatformError.failed("快手预上传没有返回 token / endPoints");
  await uploadBinary(endpoints[0], token, draft.video);

  const fileType = extname(draft.video).toLowerCase() === ".mov" ? "video/quicktime" : "video/mp4";
  const finished = asRecord((await cpPost(cookie, "/rest/cp/works/v2/video/pc/upload/finish", {
    token, fileName: basename(draft.video), fileType, fileLength: size,
  }, true, publishPage)).data);
  const mediaId = str(finished.mediaId);
  const coverKey = str(finished.coverKey);
  if (!fileId && !finished.fileId) throw PlatformError.failed("快手 finish 没有返回 fileId");
  const submitted = await cpPost(cookie, "/rest/cp/works/v2/video/pc/submit", {
    fileId: finished.fileId ?? fileId, coverKey, mediaId, coverTimeStamp: 0, caption: draft.caption,
    photoStatus: PHOTO_STATUS[draft.visibility], coverType: 1, coverTitle: "", photoType: 0,
    collectionId: "", publishTime: draft.publishAt ?? 0, longitude: "", latitude: "", notifyResult: 0,
    domain: "", secondDomain: "", downloadType: 1, disableNearbyShow: false, allowSameFrame: true,
    movieId: "", activityIds: [], coverCropped: false, pkCoverKey: "", openPrePreview: false,
    riseQuality: false, chapters: [],
  }, false, publishPage);
  const data = asRecord(submitted.data);
  return { workId: str(data.workId ?? data.photoId ?? data.id) };
}
