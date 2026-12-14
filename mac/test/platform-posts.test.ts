import { describe, expect, test } from "bun:test";
import { postsFrom } from "../src/main/platforms/douyin/adapter";
import { channelsCursor, channelsNext, postFrom as channelsPost } from "../src/main/platforms/channels/publish";

describe("抖音作品列表", () => {
  test("完播率从同一次返回的 items[] 里按发布时间对上", () => {
    const json = {
      aweme_list: [
        { aweme_id: "7706", create_time: 100, desc: "登月", status: {}, statistics: { aweme_id: "7706", play_count: 3466, digg_count: 113, collect_count: 8 } },
        { aweme_id: "7705", create_time: 50, desc: "二战", status: {}, statistics: { aweme_id: "7705", play_count: 10 } },
      ],
      items: [{ create_time: 100, metrics: { completion_rate: "0.011173", view_count: "3468" } }],
    };
    const posts = postsFrom(json);
    expect(posts.map((p) => p.id)).toEqual(["7706", "7705"]);
    expect(posts[0].metrics.completionRate).toBeCloseTo(0.011173, 6);
    expect(posts[0].metrics.collects).toBe(8);
    expect("completionRate" in posts[1].metrics).toBe(false);
  });
});

describe("视频号作品列表", () => {
  test("带上完播率和收藏", () => {
    const p = channelsPost({ objectId: "export/1", createTime: 1, visibleType: 1, readCount: 5028, favCount: 14, fullPlayRate: 0.08, desc: { description: "登月" } });
    expect(p.metrics.completionRate).toBe(0.08);
    expect(p.metrics.favorites).toBe(14);
  });

  test("翻页游标：页码 | 上一页的 lastBuff；没有更多就停", () => {
    expect(channelsCursor(null)).toEqual({ page: 1, buff: "" });
    expect(channelsCursor("3|abc|d")).toEqual({ page: 3, buff: "abc|d" });
    expect(channelsNext(1, { continueFlag: 1, lastBuff: "xyz", list: [{}] })).toBe("2|xyz");
    expect(channelsNext(5, { continueFlag: 0, lastBuff: "xyz", list: [{}] })).toBeNull();
    expect(channelsNext(2, { continueFlag: 1, lastBuff: "xyz", list: [] })).toBeNull();
  });
});
