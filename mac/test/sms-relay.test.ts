import { describe, expect, test } from "bun:test";
import { maskPhone, waitForCode } from "../src/main/smsRelay";

describe("短信验证码中转", () => {
  test("手机号打码：留前三后四", () => {
    expect(maskPhone("13812345678")).toBe("138****5678");
    expect(maskPhone("+86 138 1234 5678")).toBe("+86 138****5678");
    expect(maskPhone("")).toBe("");
    expect(maskPhone("138****5678")).toBe("138****5678");
  });

  test("一直问到有验证码；取消 / 过期就停", async () => {
    const replies = [{ status: "sent" }, { status: "sent" }, { status: "answered", code: "246810" }];
    const asked: number[] = [];
    const code = await waitForCode(async (wait) => { asked.push(wait); return replies.shift()!; }, 60_000);
    expect(code).toBe("246810");
    expect(asked.every((w) => w > 0 && w <= 60)).toBe(true);
    await expect(waitForCode(async () => ({ status: "cancelled" }), 60_000)).rejects.toThrow("取消");
    await expect(waitForCode(async () => ({ status: "expired" }), 60_000)).rejects.toThrow("过期");
  });

  test("等太久就放弃", async () => {
    await expect(waitForCode(async () => ({ status: "sent" }), 1)).rejects.toThrow("没等到");
  });
});
