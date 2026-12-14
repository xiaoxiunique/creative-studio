import { describe, expect, test } from "bun:test";
import { extractMaskedPhone, startSmsRelayBridge, type VerifySmsHandle } from "../src/main/platforms/douyin/publish";

describe("抖音发布短信验证即时通知", () => {
  test("优先从验证弹窗文本提取打码手机号，兜底使用账号 loginPhone", () => {
    expect(extractMaskedPhone("验证码将发送至 138****5678 请查收", "13900001111")).toBe("138****5678");
    expect(extractMaskedPhone("确认是本人操作", "13912345678")).toBe("139****5678");
    expect(extractMaskedPhone("确认是本人操作", null)).toBe("");
  });

  test("手机填回验证码时立刻触发自动回填，且结束时不再重复 cancel", async () => {
    let resolveCode!: (code: string) => void;
    let cancelled = 0;
    const sms: VerifySmsHandle = {
      wait: () => new Promise<string>((r) => { resolveCode = r; }),
      cancel: async () => { cancelled++; },
    };
    const filled: string[] = [];
    const bridge = startSmsRelayBridge(sms, 60_000, async (code) => { filled.push(code); });

    resolveCode("654321");
    await new Promise((r) => setTimeout(r, 10));
    expect(filled).toEqual(["654321"]);

    await bridge.stop();
    expect(cancelled).toBe(0);
  });

  test("电脑端直接完成或超时退出时，自动取消未答复的手机短信单", async () => {
    let cancelled = 0;
    const sms: VerifySmsHandle = {
      wait: () => new Promise<string>(() => {}),
      cancel: async () => { cancelled++; },
    };
    const filled: string[] = [];
    const bridge = startSmsRelayBridge(sms, 60_000, async (code) => { filled.push(code); });

    await bridge.stop();
    expect(filled).toEqual([]);
    expect(cancelled).toBe(1);
  });

  test("短信中转不可用（null）时优雅降级不报错", async () => {
    const bridge = startSmsRelayBridge(null, 60_000, async () => {});
    await bridge.stop();
  });
});
