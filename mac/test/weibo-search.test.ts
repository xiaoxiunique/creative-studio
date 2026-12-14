import { expect, test } from "bun:test";
import { searchHitFrom, searchHits } from "../src/main/platforms/weibo/client";

const mblog = {
  mid: "5374530914877497", id: "5374530914877497", bid: "RvgT9ksRj",
  created_at: "Thu Dec 10 10:58:06 +0800 2026",
  text: '<a href="/search?q=%23小红书封号%23">#小红书封号#</a>小红书真是有病，莫名其妙封号<br />新手机号还注册不了',
  comments_count: 1, reposts_count: 0, attitudes_count: 3,
  user: { id: 7734991044, screen_name: "小吉米_jimi", followers_count: "483" },
};

test("a realtime search hit: plain text, author, when, counts and its link", () => {
  expect(searchHitFrom(mblog)).toEqual({
    mid: "5374530914877497",
    url: "https://weibo.com/7734991044/RvgT9ksRj",
    author: "小吉米_jimi", uid: "7734991044", followers: 483,
    text: "#小红书封号#小红书真是有病，莫名其妙封号\n新手机号还注册不了",
    publishedAt: "2026-12-10T02:58:06.000Z",
    comments: 1, reposts: 0, likes: 3,
  });
});

test("hits come out of the cards and their groups, skipping cards without a post", () => {
  const payload = { ok: 1, data: { cards: [{ card_type: 11, card_group: [{ mblog }, { card_type: 4 }] }, { card_type: 9, mblog: { ...mblog, mid: "2", bid: "B" } }, { card_type: 42 }] } };
  expect(searchHits(payload).map((h) => h.mid)).toEqual(["5374530914877497", "2"]);
  expect(searchHits({ ok: 1, data: {} })).toEqual([]);
});

test("cookies for m.weibo.cn take weibo.cn's SUB, those for weibo.com take weibo.com's", async () => {
  const { mergeCookies } = await import("../src/main/platforms/weibo/client");
  const jars = { "weibo.com": [{ name: "SUB", value: "com" }, { name: "XSRF-TOKEN", value: "x" }], "sina.com.cn": [{ name: "SUB", value: "sina" }], "weibo.cn": [{ name: "SUB", value: "cn" }, { name: "_T_WM", value: "t" }] };
  const sorted = (c: string) => c.split("; ").sort();
  expect(sorted(mergeCookies(jars, "weibo.com"))).toEqual(["SUB=com", "XSRF-TOKEN=x", "_T_WM=t"]);
  expect(sorted(mergeCookies(jars, "weibo.cn"))).toEqual(["SUB=cn", "XSRF-TOKEN=x", "_T_WM=t"]);
});
