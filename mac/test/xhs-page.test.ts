import { describe, expect, test } from "bun:test";
import * as xhs from "../src/main/platforms/xhs/adapter";

describe("小红书：读创作者站自己加载的数据", () => {
  test("首页 personal_info：昵称、头像、小红书号、关注 / 粉丝 / 获赞与收藏", () => {
    const profile = xhs.profileFromPersonalInfo({
      name: "全占说", avatar: "http://img.xiaohongshu.com/avatar/a.jpg", follow_count: 275, fans_count: 122, faved_count: 638, red_num: "49935825419",
    }, "69a2daa20000000024024e87")!;
    expect(profile).toMatchObject({
      uid: "69a2daa20000000024024e87", nickname: "全占说", handle: "49935825419", avatarUrl: "https://img.xiaohongshu.com/avatar/a.jpg",
      metrics: { following: 275, followers: 122, likes_and_collects: 638 },
    });
    expect(xhs.profileFromPersonalInfo({}, "u")).toBeNull();
  });

  test("笔记管理的列表：每条笔记、下一页、笔记总数", () => {
    const note = { id: "6af95e43000000002903c925", display_title: "互联网是怎么来的", type: "video", view_count: 147, likes: 2, permission_code: 0, time: "2026-11-15 15:24" };
    const page = xhs.postsPageFrom({
      page: 1, notes: [note],
      tags: [{ id: "special.note_time_desc", name: "所有笔记", notes_count: 10 }, { id: "special.video", notes_count: 8 }],
    }, 0);
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]).toMatchObject({ id: "6af95e43000000002903c925", title: "互联网是怎么来的", metrics: { views: 147, likes: 2 } });
    expect(page.nextCursor).toBe("1");
    expect(page.total).toBe(10);
    // 没有下一页：page 是 -1，或者这一页是空的
    expect(xhs.postsPageFrom({ page: -1, notes: [note], tags: [] }, 3).nextCursor).toBeNull();
    expect(xhs.postsPageFrom({ page: 4, notes: [], tags: [] }, 3).nextCursor).toBeNull();
    // 站点翻到最后一页 page 照样给下一页的号：看过的够总数了就没有下一页
    const ten = Array.from({ length: 10 }, (_, i) => ({ ...note, id: `n${i}` }));
    const all = [{ id: "special.note_time_desc", notes_count: 10 }];
    expect(xhs.postsPageFrom({ page: 1, notes: ten, tags: all }, 0).nextCursor).toBeNull();
    expect(xhs.postsPageFrom({ page: 1, notes: ten, tags: [{ id: "special.note_time_desc", notes_count: 11 }] }, 0).nextCursor).toBe("1");
  });
});
