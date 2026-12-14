import { expect, test } from "bun:test";
import { cameBack, nextDelay, shownStatus } from "../src/renderer/src/amuxSocket";

test("重连退避 1,2,4…封顶 30 秒", () => {
  expect([0, 1, 2, 5, 9].map(nextDelay)).toEqual([1000, 2000, 4000, 30000, 30000]);
  expect(nextDelay(3)).toBe(8000);
  expect(nextDelay(4)).toBe(16000);
});

test("断过一次后，重连途中（connecting）仍算连不上，直到 live", () => {
  expect(shownStatus("connecting", "connecting")).toBe("connecting");
  expect(shownStatus("connecting", "live")).toBe("live");
  expect(shownStatus("live", "offline")).toBe("offline");
  expect(shownStatus("offline", "connecting")).toBe("offline");
  expect(shownStatus("offline", "live")).toBe("live");
  expect(shownStatus("live", "connecting")).toBe("connecting");
});

test("从连不上回到 live 才算恢复（第一次连上不算）", () => {
  expect(cameBack("offline", "live")).toBe(true);
  expect(cameBack("connecting", "live")).toBe(false);
  expect(cameBack("live", "live")).toBe(false);
  expect(cameBack("offline", "offline")).toBe(false);
});
