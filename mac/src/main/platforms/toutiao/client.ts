import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import {
  PlatformError, asArray, asRecord, isPlatformError, metrics, str,
  type PlatformPost, type PlatformProfile, type PostPage,
} from "../common";

/// 今日头条（mp.toutiao.com）图文：所有请求都在账号自己的后台页里发，
/// 页面风控 SDK（secsdk）会给 fetch 补 msToken / a_bogus；写操作再带
/// x-secsdk-csrf-token（HEAD /spice/image 换）和 tt-anti-token（GET /tt-anti-token）。
/// 认人、列表、统计走 GET；发布 POST /mp/agw/article/publish（save=1 发布、save=0 存草稿）。

const MP = "https://mp.toutiao.com";
const HOME = `${MP}/profile_v4/index`;
const PUBLISH_PAGE = `${MP}/profile_v4/graphic/publish`;
const PUBLISH_PATH = "/mp/agw/article/publish?source=mp&type=article&aid=1231&mp_publish_ab_val=0";
const PAGE_SIZE = 20;

export const TITLE_MIN = 2;
export const TITLE_MAX = 30;
export const COVER_MAX_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

interface PageResponse {
  status: number;
  text: string;
}

const query = (params: Record<string, string | number>) =>
  Object.entries(params).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join("&");

const formEncode = (data: Record<string, string>) =>
  Object.entries(data).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");

const isLoginUrl = (url: string) =>
  /\/auth\/page\/login|\/login(?:\?|$)/.test(url) || url.includes("sso.toutiao.com");

/** 页面已经在 mp.toutiao.com 上就继续用；跳登录页说明登录态失效 */
export async function ensureCreatorPage(page: PageHandle, url: string | null = null): Promise<void> {
  const current = ports().page.url(page);
  if (isLoginUrl(current)) throw PlatformError.loginRequired();
  const target = url ?? HOME;
  if (!current.startsWith(`${MP}/`) || (url !== null && !current.startsWith(url))) {
    await ports().page.load(page, target);
    // 页面自己的安全 SDK 在 load 之后才初始化，给它一点时间；列表 / 认人不强依赖它
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  await ports().page.waitFor(page, "location.hostname === 'mp.toutiao.com'", 15_000);
  const landed = ports().page.url(page);
  if (isLoginUrl(landed)) throw PlatformError.loginRequired();
}

async function pageFetch(
  page: PageHandle, method: "GET" | "POST", path: string,
  init: { body?: string | null; contentType?: string | null; headers?: Record<string, string> } = {},
): Promise<PageResponse> {
  return ports().page.evaluate<PageResponse>(page, `
    const headers = Object.assign({ Accept: 'application/json, text/plain, */*' }, args.headers || {});
    if (args.contentType) headers['Content-Type'] = args.contentType;
    try {
      const response = await fetch(args.path, {
        method: args.method,
        credentials: 'include',
        headers,
        body: args.body == null ? undefined : args.body,
        signal: AbortSignal.timeout(60000),
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { status: 0, text: '' };
    }
  `, {
    method, path, body: init.body ?? null,
    contentType: init.contentType ?? null, headers: init.headers ?? null,
  });
}

/** 头条统一响应：{ code / err_no, message, data }；20100 是 feed / 列表接口的正常标记 */
export function classify(response: PageResponse, path: string): Record<string, any> {
  if (response.status === 0) throw PlatformError.network();
  if (response.status === 401 || response.status === 403) throw PlatformError.risk();
  const text = response.text.trim();
  if (text.startsWith("<")) {
    if (/auth\/page\/login|sso\.toutiao\.com|\u767b\u5f55/i.test(text)) throw PlatformError.loginRequired();
    throw PlatformError.failed(`头条接口返回 HTML（HTTP ${response.status}，${path.split("?")[0]}）`);
  }
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(text);
  } catch {
    throw PlatformError.failed(`头条接口返回非 JSON（HTTP ${response.status}，${path.split("?")[0]}）`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw PlatformError.failed(`头条接口返回异常结构（${path.split("?")[0]}）`);
  }
  const rawCode = payload.code ?? payload.err_no;
  const code = rawCode == null ? null : Number(rawCode);
  if (code === null || code === 0 || code === 20100) return payload;
  const message = str(payload.message) ?? str(payload.msg) ?? str(payload.reason) ?? `code=${rawCode}`;
  if (code === 100004 || code === 100005 || /登录|未登录|login/i.test(message)) throw PlatformError.loginRequired();
  if (code === 2222 || code === 3001 || code === 3002) throw PlatformError.risk();
  if (code === 2103) throw PlatformError.failed("头条要求先绑定手机号，请在头条号后台完成绑定后重试");
  if (code === 3022) throw PlatformError.failed("这个头条号还没有完成创作者注册");
  throw PlatformError.failed(`头条接口失败：${message}（code=${rawCode}）`);
}

async function pageJson(
  page: PageHandle, method: "GET" | "POST", path: string,
  init: { body?: string | null; contentType?: string | null; headers?: Record<string, string> } = {},
): Promise<Record<string, any>> {
  return classify(await pageFetch(page, method, path, init), path);
}

// MARK: - 解析（纯函数）

/** get_media_info 的 media.id 是头条号（公开身份），user.id 是用户 id；账号用前者 */
export function profileFromMedia(payload: Record<string, any>): PlatformProfile | null {
  const data = asRecord(payload.data ?? payload);
  const media = asRecord(data.media);
  const user = asRecord(data.user);
  const handle = str(media.id_str ?? media.id ?? data.media_id);
  const uid = handle ?? str(user.id_str ?? user.id);
  if (!uid) return null;
  const mobileBound = asRecord(data.user).mobile_bind_ok === true || media.has_avoid_bind_phone_permission === true;
  return {
    uid,
    nickname: str(user.screen_name ?? user.name ?? media.name ?? media.media_name ?? media.screen_name) ?? `头条号 ${uid}`,
    avatarUrl: str(user.https_avatar_url ?? user.avatar_url ?? media.https_avatar_url ?? media.avatar_url),
    handle,
    metrics: {},
    extra: {
      ...(handle ? { mediaId: handle } : {}),
      ...(mobileBound ? { mobileBound: "1" } : {}),
    },
  };
}

/** /mp/fe_api/home/merge_v2：data.statistic.data（新版）或 data.statistic（旧版） */
export function statsFromMerge(payload: Record<string, any>): Record<string, number> {
  const data = asRecord(payload.data);
  const statistic = asRecord(data.statistic);
  const inner = asRecord(statistic.data);
  const source = Object.keys(inner).length ? inner : statistic;
  return metrics([
    ["followers", source.total_subscribe_count ?? source.follower_count ?? source.fans_count],
    ["views", source.total_read_play_count ?? source.total_read_count],
    ["likes", source.total_digg_count ?? source.total_like_count],
    ["posts", source.thread_count ?? source.article_count],
  ]);
}

const secondsToMillis = (value: unknown): number | null => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number > 1e12 ? Math.trunc(number) : Math.trunc(number * 1000);
};

/** /mp/agw/article/list 的一条 → 统一作品 */
export function postFrom(raw: Record<string, any>): PlatformPost | null {
  const id = str(raw.pgc_id ?? raw.item_id ?? raw.id ?? raw.group_id);
  if (!id) return null;
  const isDraft = raw.is_draft === true || Number(raw.is_draft) === 1;
  const status = str(raw.status_desc) ?? null;
  return {
    id,
    type: "note",
    title: str(raw.title),
    text: str(raw.abstract ?? raw.abstract_text ?? raw.summary),
    coverUrl: str(raw.cover_url ?? asRecord(raw.cover).url ?? raw.article_cover),
    url: str(raw.article_url)
      ?? (isDraft ? `${MP}/profile_v4/graphic/publish?pgc_id=${id}` : `https://www.toutiao.com/article/${id}/`),
    visibility: isDraft ? "private" : "public",
    publishedAt: secondsToMillis(raw.publish_time ?? raw.create_time),
    metrics: metrics([
      ["views", raw.go_detail_count_v2 ?? raw.read_count],
      ["impressions", raw.impression_count],
      ["likes", raw.digg_count],
      ["comments", raw.comment_count],
    ]),
    extra: status ? { status } : {},
  };
}

/** 文章列表响应：新版在 data.content，旧版在 data.articles；data.total 用来停翻页 */
export function postsPage(payload: Record<string, any>, page: number, size = PAGE_SIZE): PostPage {
  const data = asRecord(payload.data);
  const list = asArray(data.content ?? data.articles ?? data.list);
  const posts = list.map((item) => postFrom(asRecord(item))).filter((post): post is PlatformPost => post !== null);
  const total = Number(data.total ?? data.total_count ?? payload.total ?? 0);
  const more = posts.length >= size && (!Number.isFinite(total) || total <= 0 || page * size < total);
  return { posts, nextCursor: more ? String(page + 1) : null };
}

// MARK: - 接口

/** 登录窗口 / 粘贴 Cookie：在后台页里问 get_media_info 认人 */
export async function identify(page: PageHandle): Promise<PlatformProfile | null> {
  if (!ports().page.url(page).startsWith(`${MP}/`)) return null;
  const payload = await pageJson(page, "GET", "/mp/agw/media/get_media_info/").catch(() => null);
  return payload ? profileFromMedia(payload) : null;
}

export function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page);
    const payload = await pageJson(page, "GET", "/mp/agw/media/get_media_info/");
    const profile = profileFromMedia(payload);
    if (!profile) throw PlatformError.loginRequired();
    try {
      profile.metrics = statsFromMerge(await pageJson(page, "GET", "/mp/fe_api/home/merge_v2?app_id=1231"));
    } catch (error) {
      if (isPlatformError(error, "loginRequired")) throw error;
    }
    return profile;
  });
}

export function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page);
    const current = Math.max(1, Number(cursor ?? 1) || 1);
    const payload = await pageJson(page, "GET", "/mp/agw/article/list/?" + query({
      status: "all", from_time: 0, start_time: 0, end_time: 0, search_word: "",
      page: current, size: PAGE_SIZE, page_size: PAGE_SIZE,
    }));
    return postsPage(payload, current);
  });
}

// MARK: - 发布

export interface ToutiaoDraft {
  title: string;
  content: string;
  cover: string | null;
  draft: boolean;
  dryRun: boolean;
}

export interface UploadedImage {
  url: string;
  uri: string;
  width: number;
  height: number;
}

export interface PublishResult {
  pgcId: string | null;
  draft: boolean;
  url: string | null;
  dryRun?: boolean;
}

export function checkDraft(draft: ToutiaoDraft): void {
  const title = draft.title.trim();
  const length = [...title].length;
  if (length < TITLE_MIN || length > TITLE_MAX) {
    throw PlatformError.failed(`头条标题要 ${TITLE_MIN}–${TITLE_MAX} 字（现在是 ${length} 字）`);
  }
  if (!draft.content.trim()) throw PlatformError.failed("正文不能为空");
  if (Buffer.byteLength(draft.content, "utf8") > 1_000_000) throw PlatformError.failed("正文超过 1MB");
  if (!draft.cover) return;
  const mime = IMAGE_MIME[extname(draft.cover).toLowerCase()];
  if (!mime) throw PlatformError.failed("头条封面只支持 jpg / jpeg / png / webp");
  let size: number;
  try {
    size = statSync(draft.cover).size;
  } catch {
    throw PlatformError.failed(`找不到封面文件：${draft.cover}`);
  }
  if (size > COVER_MAX_BYTES) throw PlatformError.failed("头条封面不能超过 10MB");
}

const BLOCK_TAG = /<(?:p|div|h[1-6]|ul|ol|li|blockquote|pre|figure|section|table|img|br)\b/i;
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 正文可以是 HTML，也可以是纯文本（按空行分段） */
export function contentHtml(content: string): string {
  const text = content.trim();
  if (BLOCK_TAG.test(text)) return text;
  return text.split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** 发布表单（纯函数，方便测试）：save=1 发布，save=0 存草稿 */
export function buildPublishForm(draft: ToutiaoDraft, mediaId: string, cover: UploadedImage | null, now = Date.now()): Record<string, string> {
  const content = contentHtml(draft.content);
  const wordCount = content.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim().length;
  const covers = cover ? [{
    url: cover.url, uri: cover.uri, web_uri: cover.uri, ic_uri: "", origin_uri: cover.uri,
    width: cover.width, height: cover.height, thumb_width: cover.width, thumb_height: cover.height,
    id: 0, pos: 0, extra: { from_content: "0" },
  }] : [];
  const extra = {
    content_source: 100000000402,
    content_word_cnt: wordCount,
    is_multi_title: 0,
    sub_titles: [],
    gd_ext: { entrance: "", from_page: "publisher_mp", enter_from: "PC", device_platform: "mp", is_message: 0 },
  };
  return {
    source: "29",
    title: draft.title.trim(),
    content,
    pgc_id: "",
    title_id: `${now}_${mediaId}`,
    search_creation_info: JSON.stringify({ searchTopOne: 0, abstract: "", clue_id: "" }),
    mp_editor_stat: "{}",
    is_refute_rumor: "0",
    save: draft.draft ? "0" : "1",
    entrance: draft.draft ? "" : "main",
    timer_status: "0",
    timer_time: "",
    article_type: "0",
    educluecard: "",
    draft_form_data: JSON.stringify({ coverType: cover ? 2 : 3 }),
    pgc_feed_covers: JSON.stringify(covers),
    article_ad_type: "2",
    is_fans_article: "0",
    govern_forward: "0",
    praise: "0",
    disable_praise: "1",
    tree_plan_article: "0",
    activity_tag: "0",
    trends_writing_tag: "",
    claim_exclusive: "0",
    extra: JSON.stringify(extra),
  };
}

/** HEAD /spice/image 换 csrf；拿不到就退回 passport_csrf_token Cookie */
async function prepareCsrf(page: PageHandle): Promise<string> {
  return ports().page.evaluate<string>(page, `
    try {
      const response = await fetch('/spice/image', {
        method: 'HEAD',
        credentials: 'include',
        headers: { 'x-secsdk-csrf-request': '1', 'x-secsdk-csrf-version': '1.2.22' },
      });
      const raw = response.headers.get('x-ware-csrf-token') || '';
      const parts = raw.split(',');
      if (parts.length >= 3 && parts[0] === '0' && parts[1]) return parts[1];
    } catch (error) {}
    const cookie = document.cookie.match(/(?:^|;\\s*)passport_csrf_token=([^;]+)/);
    return cookie ? cookie[1] : '';
  `);
}

async function antiToken(page: PageHandle): Promise<string> {
  const payload = await pageJson(page, "GET", "/tt-anti-token").catch(() => null);
  if (!payload) return "";
  return str(asRecord(payload.data).token ?? payload.token) ?? "";
}

async function uploadImage(page: PageHandle, csrf: string, path: string): Promise<UploadedImage> {
  const ext = extname(path).toLowerCase();
  const mime = IMAGE_MIME[ext];
  const data = readFileSync(path);
  const response = await ports().page.evaluate<PageResponse>(page, `
    const binary = atob(args.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const form = new FormData();
    form.append('image', new File([bytes], args.name, { type: args.mime }));
    try {
      const response = await fetch('/spice/image?upload_source=20020003&aid=1231&device_platform=web&need_cover_url=1', {
        method: 'POST',
        credentials: 'include',
        body: form,
        headers: args.csrf ? { 'x-secsdk-csrf-token': args.csrf } : {},
        signal: AbortSignal.timeout(120000),
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { status: 0, text: '' };
    }
  `, { base64: data.toString("base64"), name: `cover${ext}`, mime, csrf });
  const payload = classify(response, "/spice/image");
  const body = asRecord(payload.data);
  const uri = str(body.origin_image_uri ?? body.image_uri);
  const url = str(body.origin_image_url ?? body.image_url);
  if (!uri || !url) throw PlatformError.failed(`头条封面返回缺少图片地址：${JSON.stringify(payload).slice(0, 200)}`);
  return { url, uri, width: Number(body.image_width ?? 0), height: Number(body.image_height ?? 0) };
}

export async function publish(account: Account, draft: ToutiaoDraft): Promise<PublishResult> {
  checkDraft(draft);
  if (draft.dryRun) return { pgcId: null, draft: draft.draft, url: null, dryRun: true };
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page, PUBLISH_PAGE);
    await ports().page.waitFor(
      page,
      "location.hostname === 'mp.toutiao.com' && (Boolean(window.bdms)"
        + " || !/\\[native code\\]/.test(Function.prototype.toString.call(window.fetch))"
        + " || !/\\[native code\\]/.test(Function.prototype.toString.call(XMLHttpRequest.prototype.open)))",
      10_000,
    );
    const media = await pageJson(page, "GET", "/mp/agw/media/get_media_info/");
    const profile = profileFromMedia(media);
    if (!profile) throw PlatformError.loginRequired();
    const csrf = await prepareCsrf(page);
    const cover = draft.cover ? await uploadImage(page, csrf, draft.cover) : null;
    const anti = await antiToken(page);
    const headers: Record<string, string> = {};
    if (csrf) headers["x-secsdk-csrf-token"] = csrf;
    if (anti) headers["tt-anti-token"] = anti;
    const form = buildPublishForm(draft, profile.handle ?? profile.uid, cover);
    const payload = await pageJson(page, "POST", PUBLISH_PATH, {
      body: formEncode(form),
      contentType: "application/x-www-form-urlencoded;charset=UTF-8",
      headers,
    });
    const data = asRecord(payload.data);
    const pgcId = str(data.pgc_id ?? data.pgcId);
    if (!pgcId || pgcId === "0") {
      throw PlatformError.failed(`头条没有返回有效的文章 ID：${JSON.stringify(payload).slice(0, 300)}`);
    }
    return {
      pgcId,
      draft: draft.draft,
      url: draft.draft
        ? `${MP}/profile_v4/graphic/publish?pgc_id=${pgcId}`
        : `https://www.toutiao.com/article/${pgcId}/`,
    };
  });
}
