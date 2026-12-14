import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import type { Account } from "@shared/types";
import { checkReplyText, isoSeconds, needsReply, type PlatformComment, type UnrepliedComment } from "../../comments";
import { PlatformError } from "../common";
import { onWorkerPage } from "./publish";

/// 视频号评论：在账号的后台页打开「互动管理 · 评论」，记下页面自己拉作品列表的那次请求（URL 带 _aid/_rid，
/// 请求体带 _log_finder_id 等），再照它的格式调 comment/comment_list（一级评论 + levelTwoComment）和
/// comment/create_comment（回复，2026-11-16 从页面代码里核的字段）。回复可能要手机验证（baseResp.errcode -4300）。

const PAGE = "https://channels.weixin.qq.com/platform/interaction/comment";
const COMMON = ["_log_finder_uin", "_log_finder_id", "rawKeyBuff", "pluginSessionId", "scene", "reqScene"];
const PER_POST = 60;

type Raw = Record<string, any>;

export interface ChannelsMe {
  finderId: string;
  nickname: string;
}

export function channelsComment(raw: Raw, exportId: string, me: ChannelsMe): PlatformComment {
  const mine = (r: Raw) => (!!me.finderId && r?.username === me.finderId) || (!!me.nickname && r?.commentNickname === me.nickname);
  const replies: Raw[] = raw.levelTwoComment ?? [];
  return {
    platform: "channels", postId: exportId, id: String(raw.commentId ?? ""), rootId: String(raw.commentId ?? ""),
    author: String(raw.commentNickname ?? ""), text: String(raw.commentContent ?? ""), at: isoSeconds(raw.commentCreatetime),
    likes: Number(raw.commentLikeCount) || 0, replyCount: replies.length, fromMe: mine(raw), repliedByMe: replies.some(mine), location: "",
  };
}

type Call = (path: string, extra: Raw) => Promise<Raw>;

/** 打开评论页、拿到请求格式；body 里用 call 调接口，posts 是页面拉到的那页作品 */
function onCommentPage<T>(account: Account, body: (call: Call, me: ChannelsMe) => Promise<T>): Promise<T> {
  return onWorkerPage(account, async (page: Page) => {
    const listed = page.waitForResponse((r) => /\/micro\/interaction\/.*post\/post_list/.test(r.url()), { timeout: 30_000 });
    await page.goto(PAGE, { waitUntil: "domcontentloaded" });
    if (/\/login/.test(page.url())) throw PlatformError.loginRequired();
    const first = await listed;
    const sent: Raw = JSON.parse(first.request().postData() ?? "{}");
    const common = Object.fromEntries(COMMON.filter((k) => k in sent).map((k) => [k, sent[k]]));
    const url = first.url();
    const call: Call = async (path, extra) => {
      const json: Raw = await page.evaluate(async ({ url, req }) => {
        const r = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
        return r.json();
      }, { url: url.replace("post/post_list", path), req: { ...common, ...extra, timestamp: String(Date.now()) } });
      if (json.errCode !== 0) throw PlatformError.failed(`视频号 ${path} 返回 errCode ${json.errCode ?? "无"} ${json.errMsg ?? ""}`.trim());
      return json.data ?? {};
    };
    return body(call, { finderId: String(sent._log_finder_id ?? ""), nickname: account.nickname });
  });
}

async function commentsOn(call: Call, exportId: string, me: ChannelsMe): Promise<PlatformComment[]> {
  const out: PlatformComment[] = [];
  let lastBuff = "";
  while (out.length < PER_POST) {
    const data = await call("comment/comment_list", { lastBuff, exportId, commentSelection: false, forMcn: false });
    const list: Raw[] = data.comment ?? [];
    out.push(...list.map((c) => channelsComment(c, exportId, me)));
    if (!data.downContinueFlag || list.length === 0 || !data.lastBuff || data.lastBuff === lastBuff) break;
    lastBuff = data.lastBuff;
  }
  return out;
}

export function listComments(account: Account, exportId: string): Promise<PlatformComment[]> {
  return onCommentPage(account, (call, me) => commentsOn(call, exportId, me));
}

/** 最近 days 天发的视频里，有评论的逐条看，留下没回过的 */
export function listUnreplied(account: Account, days: number): Promise<UnrepliedComment[]> {
  return onCommentPage(account, async (call, me) => {
    const since = Date.now() / 1000 - days * 86_400;
    const data = await call("post/post_list", { pageSize: 20, onlyUnread: false, needAllCommentCount: true, userpageType: 13, forMcn: false, lastBuff: "" });
    const posts = ((data.list ?? []) as Raw[]).filter((p) => (Number(p.createTime) || 0) >= since && (Number(p.commentCount) || 0) > 0);
    const out: UnrepliedComment[] = [];
    for (const p of posts) {
      const title = String(p.desc?.shortTitle?.[0]?.shortTitle ?? p.desc?.description ?? "").slice(0, 40);
      for (const c of await commentsOn(call, String(p.objectId), me)) {
        if (needsReply(c)) out.push({ ...c, accountId: account.id, postTitle: title });
      }
    }
    return out;
  });
}

export function replyComment(account: Account, exportId: string, commentId: string, text: string): Promise<{ id: string | null }> {
  const content = checkReplyText(text);
  return onCommentPage(account, async (call) => {
    // create_comment 要带被回复的那条评论本身
    const target = (await call("comment/comment_list", { lastBuff: "", exportId, commentSelection: false, forMcn: false })).comment
      ?.find((c: Raw) => String(c.commentId) === commentId);
    if (!target) throw PlatformError.failed("在这条视频的评论里没找到要回复的那条（可能被删了，或者不在第一页）");
    const data = await call("comment/create_comment", {
      replyCommentId: commentId, rootCommentId: commentId, content, clientId: randomUUID(), comment: target, exportId,
    });
    if (data.baseResp?.errcode === -4300) throw PlatformError.failed("视频号要求手机验证才能回复评论：在手机上打开视频号助手验证一次再试");
    if (data.baseResp?.errcode) throw PlatformError.failed(`视频号回复失败（${data.baseResp.errcode}）${data.baseResp.errmsg ?? ""}`);
    return { id: data.comment?.commentId ? String(data.comment.commentId) : null };
  });
}
