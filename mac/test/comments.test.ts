import { describe, expect, test } from "bun:test";
import { checkReplyText, needsReply } from "../src/main/comments";
import { douyinComment } from "../src/main/platforms/douyin/comments";
import { channelsComment } from "../src/main/platforms/channels/comments";

const ME = "3692623364883168";

describe("评论", () => {
  test("抖音：别人的评论、我回过没有", () => {
    const raw = {
      cid: "c1", aweme_id: "a1", text: "应该多说一下原因", create_time: 1794839497, digg_count: 3, reply_comment_total: 2, ip_label: "浙江",
      user: { uid: "95938601457", nickname: "路人" }, reply_comment: [{ user: { uid: "1" } }],
    };
    const c = douyinComment(raw, ME, [{ user: { uid: "1" } }, { user: { uid: ME } }]);
    expect(c).toEqual({
      platform: "douyin", postId: "a1", id: "c1", rootId: "c1", author: "路人", text: "应该多说一下原因",
      at: new Date(1794839497_000).toISOString(), likes: 3, replyCount: 2, fromMe: false, repliedByMe: true, location: "浙江",
    });
    expect(needsReply(c)).toBe(false);
    // 只看到预览里没有我、也没拉回复列表：算没回
    expect(needsReply(douyinComment(raw, ME, null))).toBe(true);
    // 预览里就有我的回复
    expect(douyinComment({ ...raw, reply_comment: [{ user: { uid: ME } }] }, ME, null).repliedByMe).toBe(true);
    // 我自己的评论不用回
    expect(needsReply(douyinComment({ ...raw, user: { uid: ME, nickname: "全占说" } }, ME, null))).toBe(false);
  });

  test("视频号：二级评论里有我（finder 号或昵称）就算回过", () => {
    const me = { finderId: "v2_me@finder", nickname: "全占说" };
    const raw = {
      commentId: "11", commentNickname: "曹威", commentContent: "土木堡读音是土木pu", commentCreatetime: "1794825126", commentLikeCount: 1,
      username: "", levelTwoComment: [],
    };
    const c = channelsComment(raw, "export/x", me);
    expect(c).toEqual({
      platform: "channels", postId: "export/x", id: "11", rootId: "11", author: "曹威", text: "土木堡读音是土木pu",
      at: new Date(1794825126_000).toISOString(), likes: 1, replyCount: 0, fromMe: false, repliedByMe: false, location: "",
    });
    expect(needsReply(c)).toBe(true);
    expect(channelsComment({ ...raw, levelTwoComment: [{ username: "v2_me@finder" }] }, "export/x", me).repliedByMe).toBe(true);
    expect(channelsComment({ ...raw, levelTwoComment: [{ username: "", commentNickname: "全占说" }] }, "export/x", me).repliedByMe).toBe(true);
    expect(channelsComment({ ...raw, username: "v2_me@finder" }, "export/x", me).fromMe).toBe(true);
  });

  test("回复内容：去空白，1–100 字", () => {
    expect(checkReplyText("  谢谢指正！  ")).toBe("谢谢指正！");
    expect(() => checkReplyText("   ")).toThrow("回复内容");
    expect(() => checkReplyText("长".repeat(101))).toThrow("100");
  });
});
