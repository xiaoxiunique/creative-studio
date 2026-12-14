import { PlatformError } from "./platforms/common";

/// 各平台评论的统一样子（抖音、视频号）：运营每天读没回过的评论、挑普通的回一句。
/// 只看一级评论；rootId 是它所在的一级评论（一级评论自己就是 rootId = id）。

export interface PlatformComment {
  platform: "douyin" | "channels";
  /** 抖音 aweme_id / 视频号 exportId */
  postId: string;
  id: string;
  rootId: string;
  author: string;
  text: string;
  at: string | null;
  likes: number;
  replyCount: number;
  /** 账号自己发的 */
  fromMe: boolean;
  /** 账号已经在它下面回过 */
  repliedByMe: boolean;
  /** IP 属地（抖音有） */
  location: string;
}

export interface UnrepliedComment extends PlatformComment {
  accountId: string;
  postTitle: string;
}

export const REPLY_MAX = 100;

export function needsReply(c: PlatformComment): boolean {
  return !c.fromMe && !c.repliedByMe;
}

export function checkReplyText(text: string): string {
  const t = text.trim();
  if (!t) throw PlatformError.failed("回复内容不能为空");
  if ([...t].length > REPLY_MAX) throw PlatformError.failed(`回复不能超过 ${REPLY_MAX} 字`);
  return t;
}

export const isoSeconds = (s: unknown): string | null => {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
};
