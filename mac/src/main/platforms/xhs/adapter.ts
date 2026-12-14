import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { platformCookieHeader } from "../../browser/partition";
import { log } from "../../log";
import { PlatformError, asArray, asRecord, metrics, str, type PlatformPost, type PlatformProfile, type PostPage } from "../common";
import * as api from "./api";
import { CREATOR, dataOf, visit } from "./pageReader";
import { createNotePayload } from "./signer";
import { uploadImage, uploadVideo } from "./uploader";

/// 小红书适配器（对照 Swift XiaohongshuAdapter）。Cookie 从账号分区现读。

export const cookieOf = (account: Account) => platformCookieHeader(account.partition, "xiaohongshu");

/** 创作者站首页 personal_info 的 data → 资料（uid 用账号自己的）。笔记数不在里面，取最近一次读笔记管理时记下的 */
export function profileFromPersonalInfo(data: Record<string, any>, uid: string): PlatformProfile | null {
  const nickname = str(data.name);
  if (!nickname) return null;
  const avatar = str(data.avatar);
  return {
    uid,
    nickname,
    avatarUrl: avatar ? api.toHttps(avatar) : null,
    handle: str(data.red_num),
    metrics: metrics([
      ["followers", data.fans_count], ["following", data.follow_count], ["likes_and_collects", data.faved_count],
    ]),
    extra: {},
  };
}

/** 创作者列表里的一条笔记 → 统一结构；permission_code == 1 为仅自己可见 */
export function postFromNote(note: Record<string, any>): PlatformPost | null {
  const id = str(note.note_id ?? note.id);
  if (!id) return null;
  return {
    id,
    type: str(note.type) === "video" ? "video" : "note",
    title: str(note.display_title ?? note.title),
    text: null,
    coverUrl: api.cover(note),
    url: `https://www.xiaohongshu.com/explore/${id}`,
    visibility: note.permission_code === 1 ? "private" : "public",
    publishedAt: api.publishedAt(note.time),
    metrics: metrics([
      ["views", note.view_count], ["likes", note.likes], ["comments", note.comments_count],
      ["shares", note.shared_count], ["collects", note.collected_count],
    ]),
    extra: str(note.xsec_token) ? { xsecToken: str(note.xsec_token)! } : {},
  };
}

/** 笔记管理每页的条数 */
const NOTES_PAGE = 10;

/** 笔记管理列表接口的 data：notes、下一页 page（没有了是 -1，最后一页也照样给下一个号）、「所有笔记」的笔记总数 */
export function postsPageFrom(data: Record<string, any>, page: number): PostPage & { total: number | null } {
  const notes = asArray(data.notes);
  const next = Number(data.page);
  const all = asArray(data.tags).map(asRecord).find((t) => t.id === "special.note_time_desc");
  const total = all ? Number(all.notes_count) : null;
  const seen = page * NOTES_PAGE + notes.length;
  const more = notes.length > 0 && Number.isFinite(next) && next > page && (total === null || seen < total);
  return {
    posts: notes.map((n) => postFromNote(asRecord(n))).filter((p): p is PlatformPost => p !== null),
    nextCursor: more ? String(next) : null,
    total,
  };
}

/** 最近一次读笔记管理时的笔记总数，资料里的「笔记」用它（检测时先读列表再读资料） */
const notesTotal = new Map<string, number>();

const PERSONAL_INFO = "/api/galaxy/creator/home/personal_info";
const postedPath = (page: number) => `/api/galaxy/v2/creator/note/user/posted?tab=0&page=${page}`;

/** 打开创作者站首页，取站点自己加载的 personal_info */
export function fetchProfile(account: Account): Promise<PlatformProfile | null> {
  return ports().page.withWorker(account, async (page) => {
    const bodies = await visit(page, `${CREATOR}/new/home`, [PERSONAL_INFO]);
    const profile = profileFromPersonalInfo(dataOf(bodies[PERSONAL_INFO], "资料"), account.uid);
    if (!profile) throw PlatformError.loginRequired();
    const total = notesTotal.get(account.id);
    if (total !== undefined) profile.metrics.posts = total;
    return profile;
  });
}

/** 打开笔记管理，取站点自己加载的那一页（第 N 页要往下滚，让站点自己翻） */
export function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  const index = Math.max(0, Number(cursor ?? "0") || 0);
  return ports().page.withWorker(account, async (page) => {
    const want = postedPath(index);
    const bodies = await visit(page, `${CREATOR}/new/note-manager`, [want], { scroll: index > 0, timeoutMs: index > 0 ? 40_000 : 20_000 });
    const result = postsPageFrom(dataOf(bodies[want], "笔记列表"), index);
    if (result.total !== null) notesTotal.set(account.id, result.total);
    return { posts: result.posts, nextCursor: result.nextCursor };
  });
}

export async function setVisibility(account: Account, noteId: string, isPrivate: boolean): Promise<void> {
  await api.setPrivacy(noteId, isPrivate, await cookieOf(account));
}

export async function deletePost(account: Account, noteId: string): Promise<void> {
  await api.deleteNote(noteId, await cookieOf(account));
}

export interface NoteDraft {
  title: string;
  desc: string;
  images: string[];
  video: { file: string; cover: string } | null;
  isPrivate: boolean;
  /** 定时发布（毫秒）；null = 立即 */
  postTime: number | null;
  topics: Array<{ id: string; name: string; type: "topic" }>;
}

/** 交给 sign.js buildCreateNotePayload 的数据（字段同搬小书 createNote）。postTime 是毫秒字符串，空串 = 立即 */
export function noteData(draft: NoteDraft, imageFileIds: string[], video: { fileId: string; coverFileId: string } | null) {
  const data: Record<string, unknown> = {
    title: draft.title, desc: draft.desc, ats: [], hash_tag: draft.topics,
    postTime: draft.postTime ? String(draft.postTime) : "", isPrivate: draft.isPrivate,
  };
  if (video) {
    data.type = "video";
    data.image_info = {};
    // 同网页版：两个 id 字段都是上传许可给的 file_id（spectrum/…）
    data.video_info = {
      fileid: video.fileId, file_id: video.fileId, timelines: [],
      cover: { fileid: video.coverFileId, file_id: video.coverFileId, frame: { ts: 0, is_user_select: false, is_upload: true } },
      chapters: [], chapter_sync_text: false, entrance: "web",
    };
  } else {
    data.type = "normal";
    data.image_info = {
      images: imageFileIds.map((fileId) => ({
        file_id: fileId, metadata: { source: -1 }, stickers: { version: 2, floating: [] },
        extra_info_json: '{"mimeType":"image/jpeg"}',
      })),
    };
    data.video_info = null;
  }
  return data;
}

/** 上传媒体 → sign.js 组请求体 → 签名发布，返回新笔记 id */
export async function publish(account: Account, draft: NoteDraft): Promise<string> {
  const cookie = await cookieOf(account);
  let data: Record<string, unknown>;
  if (draft.video) {
    const videoFileId = await uploadVideo(draft.video.file, await api.uploadPermit("video", cookie));
    const coverFileId = await uploadImage(draft.video.cover, await api.uploadPermit("image", cookie));
    data = noteData(draft, [], { fileId: videoFileId, coverFileId });
  } else {
    if (draft.images.length === 0) throw PlatformError.failed("没有要发布的图片");
    const fileIds: string[] = [];
    for (const file of draft.images) fileIds.push(await uploadImage(file, await api.uploadPermit("image", cookie)));
    data = noteData(draft, fileIds, null);
  }
  const payload = await createNotePayload(data);
  const response = await api.createNote(payload, cookie);
  log.info("XhsPublish", `发布返回：${JSON.stringify(response).slice(0, 300)}`);
  return noteIdFrom(response);
}

/** 发布接口的返回 → 新笔记 id；`success: false` 或没有 id 都是没发成 */
export function noteIdFrom(response: Record<string, any>): string {
  if (response.success === false) {
    throw PlatformError.failed(`小红书没收下这条笔记：${str(response.msg) ?? `错误码 ${response.result ?? response.code}`}`);
  }
  const result = asRecord(response.data);
  const id = str(result.id ?? result.note_id ?? response.id);
  if (!id) throw PlatformError.failed(`发布后小红书没有返回笔记 id：${JSON.stringify(response).slice(0, 200)}`);
  return id;
}

/** dryRun：拿一次上传许可、组一次请求体，不上传不发布 */
export async function dryRun(account: Account, draft: NoteDraft) {
  const cookie = await cookieOf(account);
  await api.uploadPermit(draft.video ? "video" : "image", cookie);
  const placeholders = draft.images.map((_, index) => `dry-run-${index}`);
  const payload = await createNotePayload(
    noteData(draft, placeholders, draft.video ? { fileId: "dry-run-video", coverFileId: "dry-run-cover" } : null),
  );
  return { payloadBytes: Buffer.byteLength(payload) };
}

/** 登录窗口：页面里读当前用户（Vue 状态，没有就调 user/me） */
export const CURRENT_USER_SCRIPT = `
  const unwrap = (v) => v && typeof v === 'object' && ('_rawValue' in v || '_value' in v) ? (v._rawValue ?? v._value) : v;
  const img = (v) => typeof v === 'string' && v ? (v.startsWith('//') ? 'https:' + v : v) : null;
  let u = unwrap(window.__INITIAL_STATE__?.user?.userInfo);
  if (!(u && u.userId && !u.guest)) {
    u = null;
    try {
      const r = await fetch('https://edith.xiaohongshu.com/api/sns/web/v2/user/me', { credentials: 'include' });
      const d = (await r.json())?.data;
      if (d && d.user_id && !d.guest) u = { userId: d.user_id, nickname: d.nickname, images: d.images || d.imageb, redId: d.red_id };
    } catch (_) {}
  }
  if (!u) return null;
  return { uid: u.userId, nickname: u.nickname, avatar: img(u.images || u.imageb || u.image), handle: u.redId || u.red_id };
`;
