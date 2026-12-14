import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { Account } from "@shared/types";
import { cookieValue, platformCookieHeader } from "../../browser/partition";
import { PlatformError, asArray, asRecord, count, https, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";

/// 哔哩哔哩纯协议：Cookie 来自账号分区（SESSDATA 登录态、bili_jct 当 csrf），不需要浏览器。
/// 认人走 api.bilibili.com/x/web-interface/nav，作品列表走创作中心 /x/web/archives，
/// 发视频走网页投稿同一条链：preupload → upos 分片上传 → （封面上传）→ /x/vu/web/add/v3。

const API = "https://api.bilibili.com";
const MEMBER = "https://member.bilibili.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 20;

export const TITLE_MAX = 80;
export const DESC_MAX = 2000;
export const TAG_MAX = 10;
export const TAG_LENGTH_MAX = 20;
/** 定时发布：平台要求至少 2 小时后、15 天内 */
export const SCHEDULE_MIN_MS = 2 * 3600_000;
export const SCHEDULE_MAX_MS = 15 * 24 * 3600_000;

const cookieOf = (account: Account) => platformCookieHeader(account.partition, "bilibili");

function headers(cookie: string, extra: Record<string, string> = {}): Record<string, string> {
  return { "User-Agent": UA, Accept: "application/json", Referer: `${MEMBER}/platform/home`, Origin: MEMBER, Cookie: cookie, ...extra };
}

/** B 站接口统一的 { code, message, data }：登录、风控、频率类错误转成对应的 PlatformError */
export function unwrap(payload: Record<string, any>, what: string): Record<string, any> {
  const code = Number(payload.code);
  if (code === 0) return asRecord(payload.data);
  const message = str(payload.message) ?? str(payload.msg) ?? `code=${payload.code ?? "无"}`;
  if (code === -101 || code === -111 || code === -2) throw PlatformError.loginRequired();
  if (code === -352 || code === -412 || code === -351) throw PlatformError.risk();
  if (code === -509 || code === 21070 || code === 21540) throw new PlatformError("rateLimited", `B 站提示操作太频繁：${message}`);
  if (code === -403 && /封|禁/.test(message)) throw new PlatformError("accountBanned", `B 站账号受限：${message}`);
  throw PlatformError.failed(`${what}失败：${message}`);
}

async function getJSON(cookie: string, url: string, what: string): Promise<Record<string, any>> {
  const response = await fetch(url, { headers: headers(cookie), signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 412) throw PlatformError.risk();
  let payload: Record<string, any>;
  try {
    payload = await response.json();
  } catch {
    throw PlatformError.failed(`${what}返回非 JSON（HTTP ${response.status}）`);
  }
  return unwrap(payload, what);
}

async function postJSON(cookie: string, url: string, body: unknown, what: string): Promise<Record<string, any>> {
  const response = await fetch(url, {
    method: "POST", body: JSON.stringify(body),
    headers: headers(cookie, { "Content-Type": "application/json;charset=UTF-8" }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw PlatformError.network(); });
  let payload: Record<string, any>;
  try {
    payload = await response.json();
  } catch {
    throw PlatformError.failed(`${what}返回非 JSON（HTTP ${response.status}）`);
  }
  return unwrap(payload, what);
}

// MARK: - 解析

const millis = (seconds: unknown): number | null => {
  const value = count(seconds);
  return value && value > 0 ? value * 1000 : null;
};

/** 创作中心稿件（arc_audits 里的一项：{ Archive, stat }） */
export function postFrom(item: Record<string, any>): PlatformPost {
  const archive = asRecord(item.Archive ?? item.archive ?? item);
  const stat = asRecord(item.stat ?? archive.stat);
  const bvid = str(archive.bvid);
  const aid = str(archive.aid);
  const state = count(archive.state);
  const onlySelf = Number(archive.is_only_self) === 1;
  return {
    id: bvid ?? aid ?? "",
    type: "video",
    title: str(archive.title),
    text: str(archive.desc),
    coverUrl: https(str(archive.cover)),
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : null,
    // state 0 = 已开放；负数是审核中 / 退回 / 定时等，不算公开
    visibility: onlySelf ? "private" : state === 0 ? "public" : null,
    publishedAt: millis(archive.ptime) ?? millis(archive.ctime),
    metrics: {
      views: count(stat.view) ?? 0,
      likes: count(stat.like) ?? 0,
      comments: count(stat.reply) ?? 0,
      danmaku: count(stat.danmaku) ?? 0,
      favorites: count(stat.favorite) ?? 0,
      coins: count(stat.coin) ?? 0,
      shares: count(stat.share) ?? 0,
    },
    extra: {
      ...(aid ? { aid } : {}),
      ...(state !== null ? { state: String(state) } : {}),
      ...(str(archive.state_desc) ? { stateDesc: str(archive.state_desc)! } : {}),
      ...(str(archive.reject_reason) ? { rejectReason: str(archive.reject_reason)! } : {}),
    },
  };
}

/** nav（资料）+ nav/stat（关注 / 粉丝 / 动态）→ 账号资料 */
export function profileFromNav(nav: Record<string, any>, stat: Record<string, any>): PlatformProfile | null {
  const uid = str(nav.mid);
  if (!nav.isLogin || !uid || uid === "0") return null;
  return {
    uid,
    nickname: str(nav.uname) ?? `B 站用户 ${uid}`,
    avatarUrl: https(str(nav.face)),
    handle: uid,
    metrics: {
      followers: count(stat.follower) ?? 0,
      following: count(stat.following) ?? 0,
    },
    extra: { mid: uid },
  };
}

// MARK: - 适配器

async function archivePage(cookie: string, page: number): Promise<{ posts: PlatformPost[]; total: number | null; next: string | null }> {
  const query = new URLSearchParams({
    status: "is_pubing,pubed,not_pubed", pn: String(page), ps: String(PAGE_SIZE), coop: "1", interactive: "1",
  });
  const data = await getJSON(cookie, `${MEMBER}/x/web/archives?${query}`, "读取 B 站稿件");
  const posts = asArray(data.arc_audits).map((item) => postFrom(asRecord(item)));
  const total = count(asRecord(data.page).count);
  const more = total !== null ? page * PAGE_SIZE < total : posts.length === PAGE_SIZE;
  return { posts, total, next: more ? String(page + 1) : null };
}

export async function identify(partition: string): Promise<PlatformProfile | null> {
  const cookie = await platformCookieHeader(partition, "bilibili");
  if (!cookieValue(cookie, "SESSDATA")) return null;
  let nav: Record<string, any>;
  try {
    nav = await getJSON(cookie, `${API}/x/web-interface/nav`, "读取 B 站资料");
  } catch (error) {
    // nav 未登录时 code=-101，但 data 里仍有 isLogin=false；登录窗口轮询把它当「还没登录」
    if (error instanceof PlatformError && error.kind === "loginRequired") return null;
    throw error;
  }
  const stat = await getJSON(cookie, `${API}/x/web-interface/nav/stat`, "读取 B 站关注数").catch(() => ({}));
  const profile = profileFromNav(nav, stat);
  if (!profile) return null;
  const page = await archivePage(cookie, 1).catch(() => null);
  if (page) profile.metrics.posts = page.total ?? page.posts.length;
  return profile;
}

export async function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  const cookie = await cookieOf(account);
  if (!cookieValue(cookie, "SESSDATA")) throw PlatformError.loginRequired();
  const profile = await identify(account.partition);
  if (!profile) throw PlatformError.loginRequired();
  return profile;
}

export async function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const cookie = await cookieOf(account);
  if (!cookieValue(cookie, "SESSDATA")) throw PlatformError.loginRequired();
  const page = await archivePage(cookie, Math.max(1, Number(cursor) || 1));
  return { posts: page.posts, nextCursor: page.next };
}

// MARK: - 发视频

export interface BilibiliDraft {
  video: string;
  title: string;
  desc: string;
  tags: string[];
  /** 分区 id，默认 21（生活 · 日常） */
  tid: number;
  /** 本机封面图；不传由平台从视频里取 */
  cover: string | null;
  /** 转载来源；传了就按转载（copyright 2）投稿，否则自制 */
  source: string | null;
  visibility: "public" | "private";
  /** 定时发布（毫秒时间戳） */
  publishAt: number | null;
  dryRun: boolean;
}

export interface BilibiliPublishResult {
  dryRun?: boolean;
  aid: string | null;
  bvid: string | null;
  url: string | null;
}

/** 投稿前的本地校验：标题、简介、标签、定时；返回规整后的标签 */
export function checkDraft(draft: Pick<BilibiliDraft, "title" | "desc" | "tags" | "publishAt">, now = Date.now()): string[] {
  const title = draft.title.trim();
  if (!title) throw PlatformError.failed("标题不能为空");
  if ([...title].length > TITLE_MAX) throw PlatformError.failed(`标题不能超过 ${TITLE_MAX} 个字`);
  if ([...draft.desc].length > DESC_MAX) throw PlatformError.failed(`简介不能超过 ${DESC_MAX} 个字`);
  const tags = [...new Set(draft.tags.map((tag) => tag.trim().replace(/^#|#$/g, "")).filter(Boolean))];
  if (tags.length === 0) throw PlatformError.failed("至少要一个标签");
  if (tags.length > TAG_MAX) throw PlatformError.failed(`标签最多 ${TAG_MAX} 个`);
  const long = tags.find((tag) => [...tag].length > TAG_LENGTH_MAX);
  if (long) throw PlatformError.failed(`标签「${long}」超过 ${TAG_LENGTH_MAX} 个字`);
  if (tags.some((tag) => tag.includes(","))) throw PlatformError.failed("标签里不能有逗号");
  if (draft.publishAt !== null) {
    if (draft.publishAt < now + SCHEDULE_MIN_MS) throw PlatformError.failed("定时发布要在 2 小时以后");
    if (draft.publishAt > now + SCHEDULE_MAX_MS) throw PlatformError.failed("定时发布不能超过 15 天");
  }
  return tags;
}

interface Bucket {
  auth: string;
  bizId: number;
  chunkSize: number;
  url: string;
  /** 投稿 videos[].filename：upos_uri 的文件名去掉扩展名 */
  filename: string;
}

async function preupload(cookie: string, file: string, size: number): Promise<Bucket> {
  const query = new URLSearchParams({
    probe_version: "20221109", upcdn: "bda2", zone: "cs",
    name: basename(file), size: String(size), r: "upos", profile: "ugcupos/bup", ssl: "0", version: "2.11.0", build: "2110000",
  });
  const response = await fetch(`${MEMBER}/preupload?${query}`, { headers: headers(cookie), signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (Number(data.OK) !== 1) {
    if (Number(data.code) === -101) throw PlatformError.loginRequired();
    throw PlatformError.failed(`B 站预上传失败：${str(data.message) ?? str(data.msg) ?? `HTTP ${response.status}`}`);
  }
  const auth = str(data.auth);
  const endpoint = str(data.endpoint);
  const uposUri = str(data.upos_uri);
  const bizId = count(data.biz_id);
  if (!auth || !endpoint || !uposUri || bizId === null) throw PlatformError.failed("B 站预上传没有返回 auth / endpoint / upos_uri / biz_id");
  const path = uposUri.replace(/^upos:\/\//, "");
  const name = path.split("/").pop() ?? path;
  return {
    auth, bizId,
    chunkSize: count(data.chunk_size) || 10 * 1024 * 1024,
    url: `${endpoint.startsWith("http") ? "" : "https:"}${endpoint}/${path}`,
    filename: name.replace(/\.[^.]+$/, ""),
  };
}

async function uposUpload(bucket: Bucket, file: string, size: number): Promise<void> {
  const auth = { "X-Upos-Auth": bucket.auth, "User-Agent": UA };
  const init = await fetch(`${bucket.url}?uploads&output=json`, { method: "POST", headers: auth, signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw PlatformError.network(); });
  const initData = await init.json().catch(() => ({})) as Record<string, any>;
  const uploadId = str(initData.upload_id);
  if (!uploadId) throw PlatformError.failed(`B 站上传初始化失败：${JSON.stringify(initData).slice(0, 200)}`);

  const chunks = Math.ceil(size / bucket.chunkSize);
  const parts: Array<{ partNumber: number; eTag: string }> = [];
  const fd = openSync(file, "r");
  try {
    for (let chunk = 0; chunk < chunks; chunk++) {
      const start = chunk * bucket.chunkSize;
      const length = Math.min(bucket.chunkSize, size - start);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, start);
      const query = new URLSearchParams({
        partNumber: String(chunk + 1), uploadId, chunk: String(chunk), chunks: String(chunks),
        size: String(length), start: String(start), end: String(start + length), total: String(size),
      });
      let lastError = "";
      let done = false;
      // 单个分片偶尔超时或 5xx，重试 3 次再放弃
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const response = await fetch(`${bucket.url}?${query}`, {
            method: "PUT", body: buffer, headers: { ...auth, "Content-Type": "application/octet-stream" },
            signal: AbortSignal.timeout(5 * 60_000),
          });
          if (response.ok) done = true;
          else lastError = `HTTP ${response.status}`;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      if (!done) throw PlatformError.failed(`B 站视频分片 ${chunk + 1}/${chunks} 上传失败：${lastError}`);
      parts.push({ partNumber: chunk + 1, eTag: "etag" });
    }
  } finally {
    closeSync(fd);
  }

  const query = new URLSearchParams({
    output: "json", name: basename(file), profile: "ugcupos/bup", uploadId, biz_id: String(bucket.bizId),
  });
  const complete = await fetch(`${bucket.url}?${query}`, {
    method: "POST", body: JSON.stringify({ parts }), headers: { ...auth, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(120_000),
  }).catch(() => { throw PlatformError.network(); });
  const result = await complete.json().catch(() => ({})) as Record<string, any>;
  if (Number(result.OK) !== 1) throw PlatformError.failed(`B 站上传合并失败：${JSON.stringify(result).slice(0, 200)}`);
}

const COVER_MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

async function uploadCover(cookie: string, csrf: string, file: string): Promise<string> {
  const mime = COVER_MIME[extname(file).toLowerCase()];
  if (!mime) throw PlatformError.failed("封面只支持 jpg / png / webp");
  const body = new URLSearchParams({ csrf, cover: `data:${mime};base64,${readFileSync(file).toString("base64")}` });
  const response = await fetch(`${MEMBER}/x/vu/web/cover/up?ts=${Date.now()}`, {
    method: "POST", body, headers: headers(cookie, { "Content-Type": "application/x-www-form-urlencoded" }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw PlatformError.network(); });
  const data = unwrap(await response.json().catch(() => ({ code: -1, message: `HTTP ${response.status}` })), "上传 B 站封面");
  const url = str(data.url);
  if (!url) throw PlatformError.failed("B 站封面上传没有返回地址");
  return url;
}

/** 投稿请求体（网页投稿 add/v3 的字段） */
export function submitBody(draft: BilibiliDraft, tags: string[], filename: string, bizId: number, cover: string, csrf: string) {
  return {
    copyright: draft.source ? 2 : 1,
    source: draft.source ?? "",
    tid: draft.tid,
    cover,
    title: draft.title.trim(),
    desc_format_id: 0,
    desc: draft.desc,
    dynamic: "",
    subtitle: { open: 0, lan: "" },
    tag: tags.join(","),
    videos: [{ filename, title: "", desc: "", cid: bizId }],
    ...(draft.publishAt !== null ? { dtime: Math.floor(draft.publishAt / 1000) } : {}),
    open_subtitle: false,
    interactive: 0,
    dolby: 0,
    lossless_music: 0,
    no_reprint: draft.source ? 0 : 1,
    is_only_self: draft.visibility === "private" ? 1 : 0,
    up_selection_reply: false,
    up_close_reply: false,
    up_close_danmu: false,
    csrf,
  };
}

export async function publish(account: Account, draft: BilibiliDraft): Promise<BilibiliPublishResult> {
  const size = statSync(draft.video).size;
  if (!size) throw PlatformError.failed("视频文件是空的");
  const tags = checkDraft(draft);
  if (draft.dryRun) return { dryRun: true, aid: null, bvid: null, url: null };
  const cookie = await cookieOf(account);
  const csrf = cookieValue(cookie, "bili_jct");
  if (!cookieValue(cookie, "SESSDATA") || !csrf) throw PlatformError.loginRequired();

  const bucket = await preupload(cookie, draft.video, size);
  await uposUpload(bucket, draft.video, size);
  const cover = draft.cover ? await uploadCover(cookie, csrf, draft.cover) : "";
  const data = await postJSON(
    cookie, `${MEMBER}/x/vu/web/add/v3?ts=${Date.now()}&csrf=${encodeURIComponent(csrf)}`,
    submitBody(draft, tags, bucket.filename, bucket.bizId, cover, csrf), "B 站投稿",
  );
  const bvid = str(data.bvid);
  return { aid: str(data.aid), bvid, url: bvid ? `https://www.bilibili.com/video/${bvid}` : null };
}
