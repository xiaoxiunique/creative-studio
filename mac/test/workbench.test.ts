import { expect, test } from "bun:test";
import { MODES, initialMode, loadMode, modeForShortcut, saveMode } from "../src/renderer/src/workbench/modes";

// bun 没有 localStorage：用 Map 装一个最小实现
if (!("localStorage" in globalThis)) {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

test("模式顺序：创作 / 账号 / 运营，⌘1–3 从上到下", () => {
  expect(MODES.map((m) => [m.id, m.label, m.key])).toEqual([
    ["creation", "创作", "1"], ["accounts", "账号", "2"], ["ops", "运营", "3"],
  ]);
});
test("⌘1–3 切模式，Ctrl 和别的键不算", () => {
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "2" })).toBe("accounts");
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "1" })).toBe("creation");
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "3" })).toBe("ops");
  expect(modeForShortcut({ metaKey: false, ctrlKey: true, key: "1" })).toBeNull();
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "4" })).toBeNull();
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "5" })).toBeNull();
});
test("记住的模式不认识就回到创作", () => {
  localStorage.setItem("workbench.mode", "nope");
  expect(loadMode()).toBe("creation");
});
test("以前记住的编程、工作模式已经没了，回到创作", () => {
  localStorage.setItem("workbench.mode", "coding");
  expect(loadMode()).toBe("creation");
  localStorage.setItem("workbench.mode", "jobs");
  expect(loadMode()).toBe("creation");
});
test("存下的模式能读回来", () => {
  saveMode("ops");
  expect(localStorage.getItem("workbench.mode")).toBe("ops");
  expect(loadMode()).toBe("ops");
});
test("启动时窗口直接打开到账号页面，就从账号模式开始；否则用记住的模式", () => {
  expect(initialMode("ops", "/")).toBe("ops");
  expect(initialMode("creation", "/platform/xiaohongshu")).toBe("accounts");
  expect(initialMode("ops", "/attention")).toBe("accounts");
  expect(initialMode("accounts", "/")).toBe("accounts");
});
