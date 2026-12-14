import { cookieValue } from "../../browser/partition";
import { USER_AGENT } from "../../browser/partition";
import { PlatformError, asArray, asRecord, request, str } from "../common";
import { CREATOR, STANDARD, signHeaders } from "./signer";

/// 小红书网页接口（对照 Swift XhsAPI）。cookie 由调用方从账号分区读出传进来。

export const EDITH = "https://edith.xiaohongshu.com";
export const CREATOR_HOST = "https://creator.xiaohongshu.com";
export const WEB_ORIGIN = "https://www.xiaohongshu.com";

/** encodeURIComponent 的转义集，但逗号等原样（站点 image_formats=jpg,webp,avif 就是原样逗号） */
export function siteFormEscape(value: string): string {
  return encodeURIComponent(value).replace(/%2C/gi, ",");
}

export const a1 = (cookie: string) => cookieValue(cookie, "a1");

/** 真正会发出去的 request-target（path + query），签名就签它 */
export function wirePath(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search;
}

function commonHeaders(cookie: string, signed: Record<string, string>, creator: boolean): Record<string, string> {
  const origin = creator ? CREATOR_HOST : WEB_ORIGIN;
  return {
    "User-Agent": USER_AGENT,
    Cookie: cookie,
    Referer: origin + "/",
    Origin: origin,
    Accept: "application/json, text/plain, */*",
    ...signed,
  };
}

export async function signedGet(host: string, path: string, cookie: string, creator: boolean): Promise<Record<string, any>> {
  const key = a1(cookie);
  if (!key) throw PlatformError.loginRequired();
  const url = host + path;
  const signed = await signHeaders(wirePath(url), "", key, creator ? CREATOR : STANDARD);
  return send(url, { headers: commonHeaders(cookie, signed, creator) });
}

/** edith 域的签名 POST。body 原样作为签名材料与实发 body；creator 档带 creator Origin（sameSite 额外带 Sec-Fetch-Site） */
export async function signedPost(
  path: string, body: string | null, cookie: string, creator: boolean, sameSite: boolean, base = EDITH,
): Promise<Record<string, any>> {
  const key = a1(cookie);
  if (!key) throw PlatformError.loginRequired();
  const url = base + path;
  const signed = await signHeaders(wirePath(url), body ?? "", key, creator ? CREATOR : STANDARD);
  const headers = commonHeaders(cookie, signed, creator);
  if (body !== null) headers["Content-Type"] = "application/json;charset=UTF-8";
  if (sameSite) headers["Sec-Fetch-Site"] = "same-site";
  return send(url, { method: "POST", headers, body: body ?? undefined });
}

/** 写接口 JSON body：键排序的紧凑 JSON（签名材料与实发 body 同一份字节） */
export function jsonBody(object: Record<string, unknown>): string {
  return JSON.stringify(sortKeys(object));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, sortKeys((value as any)[key])]));
  }
  return value;
}

async function send(url: string, init: RequestInit): Promise<Record<string, any>> {
  const response = await request(url, init);
  const text = await response.text();
  let json: Record<string, any>;
  try {
    json = JSON.parse(text);
  } catch {
    if (response.status === 406) throw PlatformError.failed("小红书签名校验失败（406）");
    throw PlatformError.failed(`小红书接口返回异常（HTTP ${response.status}）`);
  }
  classify(json);
  return json;
}

/** -100 登录失效、300013 限频、461/471/-13002/300030+ 风控 */
export function classify(json: Record<string, any>): void {
  const code = typeof json.code === "number" ? json.code : 0;
  if (json.success === true || code === 0) return;
  const message = typeof json.msg === "string" ? json.msg : "";
  if (code === -100) throw PlatformError.loginRequired();
  if (code === 300013) throw new PlatformError("rateLimited");
  if ([461, 471, -13002, -13020].includes(code) || (code >= 300030 && code <= 300039)) throw PlatformError.risk();
  if (message.includes("登录")) throw PlatformError.loginRequired();
  throw PlatformError.failed(message || `小红书接口失败（${code}）`);
}

// MARK: - 读

// MARK: - 写

/** 可见性：参数全在 query（键按字母序，user_ids 空值），无 body */
export function privacyPath(noteId: string, isPrivate: boolean): string {
  return `/web_api/sns/v1/note/privacy?note_id=${siteFormEscape(noteId)}&privacy=${isPrivate ? 1 : 0}&source=2&user_ids=`;
}

export async function setPrivacy(noteId: string, isPrivate: boolean, cookie: string): Promise<void> {
  await signedPost(privacyPath(noteId, isPrivate), null, cookie, true, true);
}

/** 删除：先 permission/validate {function_type: delete}，再 postgw/note/delete */
export async function deleteNote(noteId: string, cookie: string): Promise<void> {
  await signedPost("/web_api/sns/capa/postgw/permission/validate", jsonBody({ function_type: "delete", note_id: noteId }), cookie, true, true);
  await signedPost("/web_api/sns/capa/postgw/note/delete", jsonBody({ note_id: noteId }), cookie, true, true);
}

export interface UploadPermit {
  fileId: string;
  token: string;
  uploadAddr: string;
}

/** 上传许可。视频选上传地址是 ros-upload 的那张（分片固定发往那里） */
export async function uploadPermit(scene: "image" | "video", cookie: string): Promise<UploadPermit> {
  const path = `/api/media/v1/upload/creator/permit?biz_name=spectrum&file_count=1&scene=${scene}&source=web&version=1`;
  const json = await signedGet(CREATOR_HOST, path, cookie, true);
  const permits = asArray(asRecord(json.data).uploadTempPermits).flatMap((permit: any) => {
    const fileId = str(asArray(permit.fileIds)[0]);
    const token = str(permit.token);
    const uploadAddr = str(permit.uploadAddr);
    return fileId && token && uploadAddr ? [{ fileId, token, uploadAddr }] : [];
  });
  const chosen = scene === "video" ? permits.find((p) => p.uploadAddr.includes("ros-upload.xiaohongshu.com")) ?? permits[0] : permits[0];
  if (!chosen) throw PlatformError.failed("没拿到小红书上传许可，请稍后重试");
  return chosen;
}

/** 发布：body 是 sign.js 生成的字符串（原样签、原样发），creator 签名档，不带 Sec-Fetch-Site */
export async function createNote(payload: string, cookie: string): Promise<Record<string, any>> {
  return signedPost("/web_api/sns/v2/note", payload, cookie, true, false);
}

// MARK: - 字段解析

export function imageURL(image: Record<string, any>): string | null {
  for (const key of ["url_default", "url", "url_pre", "original", "origin_url"]) {
    const value = image[key];
    if (typeof value === "string" && value.startsWith("http")) return toHttps(value);
  }
  const infoList = asArray(image.info_list);
  const wb = infoList.find((info: any) => info.image_scene === "WB_DFT");
  if (typeof wb?.url === "string" && wb.url.startsWith("http")) return toHttps(wb.url);
  const any = infoList.map((info: any) => info.url).find((u: unknown) => typeof u === "string" && u.startsWith("http"));
  return any ? toHttps(any) : null;
}

export const images = (note: Record<string, any>): any[] => asArray(note.image_list ?? note.images_list);

export function cover(note: Record<string, any>): string | null {
  const first = images(note)[0];
  if (first) {
    const url = imageURL(first);
    if (url) return url;
  }
  if (note.cover && typeof note.cover === "object") return imageURL(note.cover);
  if (typeof note.cover === "string" && note.cover.startsWith("http")) return toHttps(note.cover);
  return null;
}

export const toHttps = (url: string) => (url.startsWith("http://") ? "https://" + url.slice(7) : url);

/** 毫秒时间戳，或创作者接口的 "2025-07-08 16:00"（北京时间） */
export function publishedAt(value: unknown): number | null {
  if (typeof value === "number" && value > 0) return value;
  const text = str(value);
  if (!text) return null;
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}+08:00`);
}
