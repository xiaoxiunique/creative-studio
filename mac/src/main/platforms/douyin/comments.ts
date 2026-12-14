import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import type { PageHandle } from "../../../ports/page";
import { checkReplyText, isoSeconds, needsReply, type PlatformComment, type UnrepliedComment } from "../../comments";
import { ensureCreatorPage, pageRequest, postsFrom, query, WRITE_PARAMS } from "./adapter";

/// 抖音评论：在账号的创作者后台页里调「评论管理」用的接口（a_bogus / msToken 由页面的 SDK 补）。
/// 列表 web/comment/list/select（一级评论，带回复预览 reply_comment）；回复列表 web/comment/list/reply；
/// 回复 janus/creator/comment/aweme/v1/comment/publish（reply_id = 一级评论 cid），2026-11-16 从创作者中心代码里核的。

const LIST = "/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/";
const REPLIES = "/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/reply/";
const PUBLISH = "/aweme/janus/creator/comment/aweme/v1/comment/publish/";
const READ = { channel_id: 618, app_id: 2906, aid: 2906, device_platform: "webapp" };
/// 一条作品最多看这么多条一级评论
const PER_POST = 60;

type Raw = Record<string, any>;

/** replies 是拉回来的回复列表；null 表示没拉，只看预览 */
export function douyinComment(raw: Raw, myUid: string, replies: Raw[] | null): PlatformComment {
  const mine = (r: Raw) => String(r?.user?.uid ?? "") === myUid;
  return {
    platform: "douyin", postId: String(raw.aweme_id ?? ""), id: String(raw.cid ?? ""), rootId: String(raw.cid ?? ""),
    author: String(raw.user?.nickname ?? ""), text: String(raw.text ?? ""), at: isoSeconds(raw.create_time),
    likes: Number(raw.digg_count) || 0, replyCount: Number(raw.reply_comment_total) || 0,
    fromMe: mine(raw), repliedByMe: [...(raw.reply_comment ?? []), ...(replies ?? [])].some(mine), location: String(raw.ip_label ?? ""),
  };
}

async function commentsOn(page: PageHandle, awemeId: string, myUid: string): Promise<PlatformComment[]> {
  const out: PlatformComment[] = [];
  let cursor = 0;
  while (out.length < PER_POST) {
    const json = await pageRequest(page, "GET", `${LIST}?${query({ ...READ, aweme_id: awemeId, cursor, count: 20, comment_select_options: 0, sort_options: 0 })}`);
    const list: Raw[] = json.comments ?? [];
    for (const raw of list) {
      let c = douyinComment(raw, myUid, null);
      // 预览里没有我、但有回复：拉回复列表再看一眼
      if (needsReply(c) && c.replyCount > 0) {
        const replies = await pageRequest(page, "GET", `${REPLIES}?${query({ ...READ, item_id: awemeId, comment_id: c.id, cursor: 0, count: 20 })}`);
        c = douyinComment(raw, myUid, replies.comments ?? []);
      }
      out.push(c);
    }
    const next = Number(json.cursor) || 0;
    if (!(json.has_more === 1 || json.has_more === true) || list.length === 0 || next === cursor) break;
    cursor = next;
  }
  return out;
}

export function listComments(account: Account, awemeId: string): Promise<PlatformComment[]> {
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page);
    return commentsOn(page, awemeId, account.uid);
  });
}

/** 最近 days 天发的作品里，有评论的逐条看，留下没回过的 */
export function listUnreplied(account: Account, days: number): Promise<UnrepliedComment[]> {
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page);
    const since = Date.now() - days * 86_400_000;
    const json = await pageRequest(page, "GET", "/janus/douyin/creator/pc/work_list?" + query({
      status: 0, count: 20, max_cursor: 0, scene: "star_atlas", device_platform: "android", aid: 1128,
    }));
    const posts = postsFrom(json).filter((p) => (p.publishedAt ?? 0) >= since && (p.metrics.comments ?? 0) > 0);
    const out: UnrepliedComment[] = [];
    for (const post of posts) {
      for (const c of await commentsOn(page, post.id, account.uid)) {
        if (needsReply(c)) out.push({ ...c, accountId: account.id, postTitle: post.title ?? "" });
      }
    }
    return out;
  });
}

export function replyComment(account: Account, awemeId: string, commentId: string, text: string): Promise<{ id: string | null }> {
  const content = checkReplyText(text);
  return ports().page.withWorker(account, async (page) => {
    await ensureCreatorPage(page, "https://creator.douyin.com/creator-micro/interactive/comment");
    const json = await pageRequest(page, "POST", `${PUBLISH}?${query(WRITE_PARAMS)}`,
      query({ aweme_id: awemeId, text: content, reply_id: commentId, text_extra: "[]", channel_id: 618 }),
      "application/x-www-form-urlencoded; charset=UTF-8");
    return { id: json.comment?.cid ? String(json.comment.cid) : null };
  });
}
