import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import { log } from "../../log";
import {
  PlatformError, asArray, asRecord, count, sleep, str,
  type PlatformPost, type PlatformProfile, type PostPage,
} from "../common";
import { DRAFT_DEFAULTS } from "./draftFields";

/// 微信公众号（mp.weixin.qq.com）：登录后地址带 token，接口都在账号自己的后台页里带 token 发（Cookie 是 slave_sid 等）。
/// 认人：user_tag?action=get_all_data（user_info.fake_id 是公众号的数字 id，total_user_num 是关注用户数）；
/// 文章：appmsgpublish?sub=list（发表记录，含阅读 / 点赞 / 分享）；
/// 存草稿：正文里的本机图片（<img src="/绝对路径">）逐张 filetransfer 上传换成图床地址；封面 filetransfer 上传 → cropimage 裁 2.35:1 和 1:1 → operate_appmsg sub=create（表单其余字段见 draftFields）；
/// 发表：后台不让接口直接发，要在编辑页点「发表」，最后一步「微信验证」要管理员用手机微信扫码——这时把后台页亮出来等人扫。

export const MP = "https://mp.weixin.qq.com";
const PAGE_SIZE = 10;

export const TITLE_MAX = 64;
export const DIGEST_MAX = 120;
export const COVER_MAX_BYTES = 10 * 1024 * 1024;
/** 点了发表、出了「微信验证」后最多等人扫码这么久 */
const VERIFY_LIMIT_MS = 10 * 60_000;

const IMAGE_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
};

/** 登录后后台地址里的 token；没登录（还在登录页）返回 null */
export function tokenOf(url: string): string | null {
  return url.startsWith(`${MP}/`) ? url.match(/[?&]token=(\d+)/)?.[1] ?? null : null;
}

// MARK: - 后台页里发请求

interface PageResponse {
  status: number;
  text: string;
}

/** 在后台页里 fetch；form 是 urlencoded，multipart 是表单字段（file 一起放进去） */
async function pageFetch(
  page: PageHandle, method: "GET" | "POST", path: string,
  init: { form?: Record<string, string>; multipart?: Record<string, string>; file?: { field: string; base64: string; name: string; mime: string } } = {},
): Promise<PageResponse> {
  return ports().page.evaluate<PageResponse>(page, `
    let body;
    if (args.form) body = new URLSearchParams(args.form);
    if (args.multipart) {
      body = new FormData();
      for (const [key, value] of Object.entries(args.multipart)) body.append(key, value);
      if (args.file) {
        const bytes = Uint8Array.from(atob(args.file.base64), (c) => c.charCodeAt(0));
        body.append(args.file.field, new File([bytes], args.file.name, { type: args.file.mime }));
      }
    }
    try {
      const response = await fetch(args.path, { method: args.method, credentials: 'include', body, signal: AbortSignal.timeout(120000) });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { status: 0, text: '' };
    }
  `, { method, path, form: init.form ?? null, multipart: init.multipart ?? null, file: init.file ?? null });
}

/** 后台统一响应：base_resp.ret 0 是成功；200003 是会话失效 */
export function classify(response: PageResponse, path: string): Record<string, any> {
  if (response.status === 0) throw PlatformError.network();
  const where = path.split("?")[0];
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(response.text);
  } catch {
    if (/<html|登录/i.test(response.text)) throw PlatformError.loginRequired();
    throw PlatformError.failed(`公众号接口返回非 JSON（HTTP ${response.status}，${where}）`);
  }
  const base = asRecord(payload.base_resp);
  const ret = Number(base.ret ?? 0);
  if (ret === 0) return payload;
  const message = str(base.err_msg) ?? `ret=${ret}`;
  if (ret === 200003 || ret === 200040 || /invalid session|login/i.test(message)) throw PlatformError.loginRequired();
  throw PlatformError.failed(`公众号接口失败：${message}（ret=${ret}，${where}）`);
}

const withToken = (path: string, token: string) => `${path}${path.includes("?") ? "&" : "?"}token=${token}&lang=zh_CN&f=json&ajax=1`;

async function getJson(page: PageHandle, token: string, path: string): Promise<Record<string, any>> {
  return classify(await pageFetch(page, "GET", withToken(path, token)), path);
}

async function postForm(page: PageHandle, token: string, path: string, form: Record<string, string>): Promise<Record<string, any>> {
  return classify(await pageFetch(page, "POST", path, {
    form: { token, lang: "zh_CN", f: "json", ajax: "1", random: String(Math.random()), ...form },
  }), path);
}

/** 进后台拿 token：已经在后台页上就用它的，不然打开首页（登录着会跳到带 token 的后台首页） */
async function backend(page: PageHandle): Promise<string> {
  const current = tokenOf(ports().page.url(page));
  if (current) return current;
  await ports().page.load(page, `${MP}/`);
  await ports().page.waitFor(page, "/[?&]token=\\d+/.test(location.href)", 10_000);
  const token = tokenOf(ports().page.url(page));
  if (!token) throw PlatformError.loginRequired();
  return token;
}

// MARK: - 解析（纯函数）

/** user_tag?action=get_all_data：user_info 是 JSON 字符串；头像不在里面，从后台页的 wx.data 另取 */
export function profileFromUserData(payload: Record<string, any>, avatarUrl: string | null): PlatformProfile | null {
  let info: Record<string, any>;
  try {
    info = typeof payload.user_info === "string" ? JSON.parse(payload.user_info) : asRecord(payload.user_info);
  } catch {
    return null;
  }
  const uid = str(info.fake_id);
  if (!uid) return null;
  const alias = str(info.alias) ?? str(info.user_name);
  return {
    uid,
    nickname: str(info.nick_name) ?? `公众号 ${uid}`,
    handle: alias,
    avatarUrl,
    metrics: { followers: count(payload.total_user_num) ?? 0 },
    extra: { alias: alias ?? "" },
  };
}

/** appmsgpublish?sub=list 的 publish_page（已解析）：一次发表可以有多篇文章，每篇一条 */
export function postsFrom(publishPage: Record<string, any>, begin: number, size = PAGE_SIZE): PostPage {
  const posts: PlatformPost[] = [];
  for (const entry of asArray(publishPage.publish_list)) {
    let info: Record<string, any>;
    try {
      info = JSON.parse(String(asRecord(entry).publish_info ?? "{}"));
    } catch {
      continue;
    }
    const extras = asArray(info.appmsgex);
    asArray(info.appmsg_info).forEach((raw, index) => {
      const item = asRecord(raw);
      if (item.is_deleted) return;
      const ex = asRecord(extras[index]);
      const sent = count(asRecord(info.sent_info).time) ?? count(ex.create_time);
      posts.push({
        id: `${item.appmsgid}_${item.itemidx ?? index + 1}`,
        type: "note",
        title: str(item.title),
        text: str(item.digest) ?? str(ex.digest),
        coverUrl: str(item.pic_cdn_url_16_9) ?? str(item.cover) ?? str(ex.cover),
        url: str(item.content_url),
        visibility: "public",
        publishedAt: sent ? sent * 1000 : null,
        metrics: {
          views: count(item.read_num) ?? 0,
          likes: count(item.like_num) ?? 0,
          shares: count(item.share_num) ?? 0,
        },
        extra: {},
      });
    });
  }
  const total = count(publishPage.total_count) ?? 0;
  return { posts, nextCursor: begin + size < total ? String(begin + size) : null };
}

export interface Crop {
  ratio: "2.35_1" | "1_1";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 封面要两种裁法：2.35:1（消息列表）和 1:1（转发卡片、主页），都取图片中间，坐标是比例 */
export function coverCrops(width: number, height: number): [Crop, Crop] {
  const box = (ratio: number): Omit<Crop, "ratio"> => {
    if (width / height > ratio) {
      const w = (height * ratio) / width;
      return { x1: (1 - w) / 2, y1: 0, x2: (1 + w) / 2, y2: 1 };
    }
    const h = width / ratio / height;
    return { x1: 0, y1: (1 - h) / 2, x2: 1, y2: (1 + h) / 2 };
  };
  return [{ ratio: "2.35_1", ...box(2.35) }, { ratio: "1_1", ...box(1) }];
}

export interface UploadedCover {
  /** 上传原图得到的素材 id 和地址 */
  fileId: string;
  original: string;
  /** 2.35:1、1:1 两张裁好的图 */
  crops: Array<Crop & { url: string; fileId: number }>;
}

export interface MpDraft {
  title: string;
  content: string;
  author: string | null;
  digest: string | null;
  cover: string | null;
  /** false = 只存草稿 */
  publish: boolean;
  /** 发表时群发通知关注用户（订阅号一天一次） */
  notify: boolean;
  dryRun: boolean;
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

/** 存草稿表单（纯函数，方便测试）：draftFields 的默认值 + 标题、正文、摘要、作者、封面 */
export function buildDraftForm(
  draft: Pick<MpDraft, "title" | "content" | "author" | "digest">, cover: UploadedCover | null,
): Record<string, string> {
  const wide = cover?.crops.find((c) => c.ratio === "2.35_1");
  const square = cover?.crops.find((c) => c.ratio === "1_1");
  const digest = draft.digest?.trim() ?? "";
  const cropList = cover
    ? JSON.stringify({
      crop_list: cover.crops.map((c) => ({ ratio: c.ratio, x1: 0, y1: 0, x2: 0, y2: 0, file_id: c.fileId })),
      crop_list_percent: cover.crops.map((c) => ({ ratio: c.ratio, x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, file_id: c.fileId })),
    })
    : "";
  return {
    ...DRAFT_DEFAULTS,
    AppMsgId: "",
    data_seq: "0",
    title0: draft.title.trim(),
    content0: contentHtml(draft.content),
    author0: draft.author?.trim() ?? "",
    digest0: digest,
    auto_gen_digest0: digest ? "0" : "1",
    compose_info0: "",
    fileid0: cover?.fileId ?? "",
    cdn_url0: wide?.url ?? "",
    cdn_235_1_url0: wide?.url ?? "",
    cdn_3_4_url0: wide?.url ?? "",
    cdn_16_9_url0: "",
    cdn_1_1_url0: square?.url ?? "",
    cdn_url_back0: cover?.original ?? "",
    crop_list0: cropList,
    last_choose_cover_from0: "0",
  };
}

const IMG_SRC = /(<img\b[^>]*?\bsrc=")([^"]+)(")/gi;
const localPath = (src: string) => (src.startsWith("file://") ? decodeURI(src.slice(7)) : src.startsWith("/") ? src : null);

/** 正文里引用的本机图片（绝对路径或 file://），去重、按出现顺序 */
export function localImages(html: string): string[] {
  const files = [...html.matchAll(IMG_SRC)].map((m) => localPath(m[2])).filter((f): f is string => Boolean(f));
  return [...new Set(files)];
}

/** 把本机图片的 src 换成上传后的地址 */
export function withImageUrls(html: string, urls: Record<string, string>): string {
  return html.replace(IMG_SRC, (whole, head: string, src: string, tail: string) => {
    const file = localPath(src);
    return file && urls[file] ? `${head}${urls[file]}${tail}` : whole;
  });
}

function checkImage(file: string, what: string): void {
  if (!IMAGE_MIME[extname(file).toLowerCase()]) throw PlatformError.failed(`${what}只支持 jpg / jpeg / png / gif / bmp：${file}`);
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    throw PlatformError.failed(`找不到${what}文件：${file}`);
  }
  if (size > COVER_MAX_BYTES) throw PlatformError.failed(`${what}不能超过 10MB：${file}`);
}

export function checkDraft(draft: MpDraft): void {
  const length = [...draft.title.trim()].length;
  if (length < 1 || length > TITLE_MAX) throw PlatformError.failed(`公众号标题要 1–${TITLE_MAX} 字（现在是 ${length} 字）`);
  if (!draft.content.trim()) throw PlatformError.failed("正文不能为空");
  if (draft.digest && [...draft.digest.trim()].length > DIGEST_MAX) throw PlatformError.failed(`摘要不能超过 ${DIGEST_MAX} 字`);
  if (draft.publish && !draft.cover) throw PlatformError.failed("公众号发表要有封面：传 cover（本机图片）");
  for (const file of localImages(draft.content)) checkImage(file, "正文图片");
  if (draft.cover) checkImage(draft.cover, "公众号封面");
}

// MARK: - 认人、资料、文章

/** 后台页（cgi-bin/home 等）全局 wx.data：uin 是公众号的数字 id，alias 是微信号 */
const ACCOUNT_SCRIPT = `(() => {
  const d = window.wx && window.wx.data;
  if (!d || !d.uin) return null;
  return { uin: String(d.uin), nickname: d.nick_name_decode || d.nick_name || "", alias: d.alias || d.user_name || "", head: d.head_img || "" };
})()`;

/** 登录窗口：登录后进了后台（地址带 token），读页面里的 wx.data 认人 */
export async function identify(page: PageHandle): Promise<PlatformProfile | null> {
  if (!tokenOf(ports().page.url(page))) return null;
  const data = await ports().page.evaluateExpression<{ uin: string; nickname: string; alias: string; head: string } | null>(page, ACCOUNT_SCRIPT)
    .catch(() => null);
  if (!data) return null;
  return {
    uid: data.uin,
    nickname: data.nickname || `公众号 ${data.uin}`,
    handle: data.alias || null,
    avatarUrl: data.head || null,
    metrics: {},
    extra: { alias: data.alias },
  };
}

async function publishPage(page: PageHandle, token: string, begin: number, size: number): Promise<Record<string, any>> {
  const payload = await getJson(page, token, `/cgi-bin/appmsgpublish?sub=list&begin=${begin}&count=${size}&type=101_1&free_publish_type=1`);
  try {
    return JSON.parse(String(payload.publish_page ?? "{}"));
  } catch {
    throw PlatformError.failed("公众号发表记录格式不对");
  }
}

export function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return ports().page.withWorker(account, async (page) => {
    const token = await backend(page);
    const avatar = await ports().page.evaluateExpression<string | null>(page, "(window.wx && window.wx.data && window.wx.data.head_img) || null")
      .catch(() => null);
    const profile = profileFromUserData(await getJson(page, token, "/cgi-bin/user_tag?action=get_all_data"), avatar);
    if (!profile) throw PlatformError.loginRequired();
    profile.metrics.posts = count((await publishPage(page, token, 0, 1)).total_count) ?? 0;
    return profile;
  });
}

export function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  return ports().page.withWorker(account, async (page) => {
    const token = await backend(page);
    const begin = Math.max(0, Number(cursor ?? 0) || 0);
    return postsFrom(await publishPage(page, token, begin, PAGE_SIZE), begin, PAGE_SIZE);
  });
}

// MARK: - 存草稿 / 发表

/** 传一张图到素材库，返回素材 id 和图床地址 */
async function uploadImage(page: PageHandle, token: string, file: string): Promise<{ fileId: string; url: string }> {
  const mime = IMAGE_MIME[extname(file).toLowerCase()];
  const data = readFileSync(file);
  const ticket = await ports().page.evaluateExpression<{ ticket: string; user: string; time: string } | null>(page,
    "window.wx && window.wx.data ? { ticket: wx.data.ticket, user: wx.data.user_name, time: String(wx.data.time) } : null");
  if (!ticket?.ticket) throw PlatformError.failed("后台页上没有上传凭据（wx.data.ticket）");
  const path = `/cgi-bin/filetransfer?action=upload_material&f=json&ticket_id=${encodeURIComponent(ticket.user)}&ticket=${ticket.ticket}`
    + `&svr_time=${ticket.time}&writetype=doublewrite&groupid=1&scene=2&token=${token}&lang=zh_CN&seq=${Date.now()}`;
  const name = basename(file);
  const uploaded = classify(await pageFetch(page, "POST", path, {
    multipart: { id: "WU_FILE_0", name, type: mime, lastModifiedDate: new Date().toString(), size: String(data.length) },
    file: { field: "file", base64: data.toString("base64"), name, mime },
  }), "/cgi-bin/filetransfer");
  const fileId = str(uploaded.content);
  const url = str(uploaded.cdn_url);
  if (!fileId || !url) throw PlatformError.failed(`图片上传没有返回地址（${name}）：${JSON.stringify(uploaded).slice(0, 200)}`);
  return { fileId, url };
}

async function uploadCover(page: PageHandle, token: string, file: string): Promise<UploadedCover> {
  const { fileId, url: original } = await uploadImage(page, token, file);
  const size = await ports().page.evaluate<{ width: number; height: number }>(page, `
    const image = new Image();
    image.src = args.url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  `, { url: original });
  const crops = coverCrops(size.width, size.height);
  const form: Record<string, string> = { imgurl: original, size_count: String(crops.length) };
  crops.forEach((c, i) => Object.assign(form, {
    [`size${i}_x1`]: String(c.x1), [`size${i}_y1`]: String(c.y1), [`size${i}_x2`]: String(c.x2), [`size${i}_y2`]: String(c.y2), [`format${i}`]: c.ratio,
  }));
  const cropped = asArray((await postForm(page, token, "/cgi-bin/cropimage?action=crop_multi", form)).result).map(asRecord);
  if (cropped.length !== crops.length) throw PlatformError.failed("封面裁剪没有返回两张图");
  return {
    fileId,
    original,
    crops: crops.map((c, i) => ({ ...c, url: String(cropped[i].cdnurl).replace(/^http:/, "https:"), fileId: Number(cropped[i].file_id) })),
  };
}

async function createDraft(page: PageHandle, token: string, draft: MpDraft): Promise<string> {
  const urls: Record<string, string> = {};
  for (const file of localImages(draft.content)) urls[file] = (await uploadImage(page, token, file)).url;
  const cover = draft.cover ? await uploadCover(page, token, draft.cover) : null;
  const form = buildDraftForm({ ...draft, content: withImageUrls(draft.content, urls) }, cover);
  const path = `/cgi-bin/operate_appmsg?t=ajax-response&sub=create&type=77&token=${token}&lang=zh_CN`;
  const payload = classify(await pageFetch(page, "POST", path, {
    multipart: { token, lang: "zh_CN", f: "json", ajax: "1", random: String(Math.random()), ...form },
  }), "/cgi-bin/operate_appmsg");
  const id = str(payload.appMsgId);
  if (!id) throw PlatformError.failed(`保存草稿没有返回草稿 id：${JSON.stringify(payload).slice(0, 200)}`);
  return id;
}

/// 编辑页上点了「发表」之后，一次处理一个弹窗；返回看到了什么。
/// 顺序：功能介绍（我知道了）→ 创作来源声明（无需声明并发表）→ 发表设置（群发通知开关 + 发表）→ 未开群发时的确认（继续发表）→ 微信验证（扫码）
const PUBLISH_STEP = `
  const visible = [...document.querySelectorAll(".weui-desktop-dialog, .dialog")].filter((e) => e.offsetParent);
  const press = (root, label) => {
    const button = [...root.querySelectorAll("button, a")].find((b) => b.offsetParent && b.innerText.trim() === label);
    if (button) button.click();
    return Boolean(button);
  };
  if (visible.some((d) => /微信验证/.test(d.innerText))) return "verify";
  for (const dialog of visible) {
    const text = dialog.innerText;
    if (/无需声明并发表/.test(text) && press(dialog, "无需声明并发表")) return "claim";
    if (/继续发表/.test(text) && press(dialog, "继续发表")) return "continue";
    const notify = dialog.querySelector("input.weui-desktop-switch__input");
    if (/群发通知/.test(text) && notify) {
      if (notify.checked !== args.notify) {
        notify.closest("label").click();
        return "toggle";
      }
      if (press(dialog, "发表")) return "publish";
    }
    if (press(dialog, "我知道了") || press(dialog, "稍后再说")) return "dismiss";
  }
  return "none";
`;

/** 发表记录里刚发出去的那篇（标题一样、发表时间不早于点发表的时候） */
async function justPublished(page: PageHandle, token: string, title: string, since: number): Promise<PlatformPost | null> {
  const posts = postsFrom(await publishPage(page, token, 0, 3), 0, 3).posts;
  return posts.find((p) => p.title === title && (p.publishedAt ?? 0) >= since - 60_000) ?? null;
}

async function publishDraft(account: Account, page: PageHandle, token: string, appMsgId: string, draft: MpDraft): Promise<PlatformPost> {
  await ports().page.load(page, `${MP}/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&appmsgid=${appMsgId}&token=${token}&lang=zh_CN`);
  if (!(await ports().page.waitFor(page, "Boolean(document.querySelector('#js_send'))", 20_000))) {
    throw PlatformError.failed("草稿编辑页没有出现「发表」按钮");
  }
  const step = () => ports().page.evaluate<string>(page, PUBLISH_STEP, { notify: draft.notify });
  // 编辑页一打开会连着弹几个功能介绍，先关掉
  for (let i = 0; i < 8 && (await step()) === "dismiss"; i++) await sleep(800);
  const title = draft.title.trim();
  const since = Date.now();
  await ports().page.evaluateExpression(page, "document.querySelector('#js_send').click()");
  let deadline = Date.now() + 60_000;
  let verifying = false;
  try {
    while (Date.now() < deadline) {
      await sleep(3000);
      const published = await justPublished(page, token, title, since).catch(() => null);
      if (published) return published;
      const seen = await step().catch(() => "none");
      if (seen === "verify" && !verifying) {
        verifying = true;
        deadline = Date.now() + VERIFY_LIMIT_MS;
        ports().page.showWorker(account.id, true);
        log.info("WechatMpPublish", `${account.id} 发表要微信验证，已打开后台页等管理员扫码`);
        ports().system.notify(`微信公众号 · ${account.nickname}`, "发表要微信验证：请用管理员的手机微信扫弹出页面上的二维码");
      }
    }
    throw PlatformError.failed(verifying
      ? `${VERIFY_LIMIT_MS / 60_000} 分钟内没有扫码验证，文章留在草稿箱（草稿 id ${appMsgId}）`
      : `点了发表但没有发出去，文章留在草稿箱（草稿 id ${appMsgId}）`);
  } finally {
    if (verifying) ports().page.showWorker(account.id, false);
  }
}

export interface PublishResult {
  draftId: string | null;
  published: boolean;
  url: string | null;
  dryRun?: boolean;
}

export async function publish(account: Account, draft: MpDraft): Promise<PublishResult> {
  checkDraft(draft);
  if (draft.dryRun) return { draftId: null, published: false, url: null, dryRun: true };
  return ports().page.withWorker(account, async (page) => {
    const token = await backend(page);
    const draftId = await createDraft(page, token, draft);
    if (!draft.publish) return { draftId, published: false, url: null };
    const post = await publishDraft(account, page, token, draftId, draft);
    return { draftId, published: true, url: post.url };
  });
}
