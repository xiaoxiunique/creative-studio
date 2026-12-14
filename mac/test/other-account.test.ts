import { expect, test } from "bun:test";
import { loggedInAsOther } from "../src/main/platforms/common";

const profile = (uid: string) => ({ uid, nickname: "用户7517314808", handle: null, avatarUrl: null, metrics: {}, extra: {} });

test("微博、快手、头条 read the signed-in user: another uid means the session is someone else's", () => {
  expect(loggedInAsOther("weibo", "7367351291", profile("7517314808"))).toBe(true);
  expect(loggedInAsOther("weibo", "7367351291", profile("7367351291"))).toBe(false);
  expect(loggedInAsOther("kuaishou", "1", profile("2"))).toBe(true);
  expect(loggedInAsOther("toutiao", "1", profile("2"))).toBe(true);
});

test("other platforms' profiles may carry a different kind of id, so they are not judged", () => {
  expect(loggedInAsOther("xiaohongshu", "1", profile("2"))).toBe(false);
  expect(loggedInAsOther("douyin", "1", profile("2"))).toBe(false);
  expect(loggedInAsOther("weibo", "1", null)).toBe(false);
});
