import { describe, expect, test } from "bun:test";
import { leavesApp, opensOutside } from "../src/main/browser/links";

describe("App 自己的窗口里点了链接", () => {
  test("网页链接交给浏览器，App 页面不被换掉", () => {
    expect(opensOutside("https://www.douyin.com/video/1")).toBe(true);
    expect(opensOutside("http://example.com")).toBe(true);
  });
  test("App 自己的页面照常走", () => {
    expect(opensOutside("file:///Applications/薯薯桌面版.app/Contents/Resources/app/out/renderer/index.html#/ops")).toBe(false);
    expect(opensOutside("http://localhost:5173/#/ops", "http://localhost:5173/#/")).toBe(false);
  });
});

describe("App 页面不能被导航到别处", () => {
  const app = "file:///Applications/x.app/Contents/Resources/app/out/renderer/index.html#/coding";
  test("对话里的相对链接（bp 回答里常见）不能把窗口换掉", () => {
    expect(leavesApp("file:///Applications/x.app/Contents/Resources/app/out/renderer/src/foo/diff.ts", app)).toBe(true);
    expect(leavesApp("http://localhost:5173/src/foo/diff.ts", "http://localhost:5173/#/coding")).toBe(true);
  });
  test("同一个页面换路由照常", () => {
    expect(leavesApp("file:///Applications/x.app/Contents/Resources/app/out/renderer/index.html#/ops", app)).toBe(false);
    expect(leavesApp("http://localhost:5173/#/ops", "http://localhost:5173/#/coding")).toBe(false);
  });
});
