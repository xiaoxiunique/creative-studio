import { expect, test } from "bun:test";
import { loginPhone, normalizePhone } from "../src/main/platforms/douyin/renew";

test("登录手机号：去掉空格、+86，只认 11 位大陆手机号", () => {
  expect(normalizePhone("138 1234 5678")).toBe("13812345678");
  expect(normalizePhone("+86 138-1234-5678")).toBe("13812345678");
  expect(() => normalizePhone("1234")).toThrow("手机号");
});

test("没存手机号就没法用短信续", () => {
  const account = { extra: {} } as never;
  expect(loginPhone(account)).toBeNull();
  expect(loginPhone({ extra: { loginPhone: "13812345678" } } as never)).toBe("13812345678");
});

test("抖音用短信续，不点微信，锁着屏也能续", async () => {
  const { needsScreen } = await import("../src/main/platforms/channels/renewPolicy");
  expect(needsScreen("douyin")).toBe(false);
  expect(needsScreen("channels")).toBe(true);
  expect(needsScreen("kuaishou")).toBe(true);
});
