import { describe, expect, test } from "bun:test";
import { withUnlockedScreen, type ScreenControl } from "../src/main/screenUnlock";

function screen(locked: boolean, canUnlock = true, unlockError?: string) {
  const calls: string[] = [];
  const control: ScreenControl = {
    screenLocked: () => locked,
    canUnlockScreen: () => canUnlock,
    unlockScreen: async () => {
      calls.push("unlock");
      if (unlockError) throw new Error(unlockError);
      locked = false;
    },
    lockScreen: async () => {
      calls.push("lock");
      locked = true;
    },
  };
  return { control, calls };
}

describe("锁屏时先解锁、做完再锁回去", () => {
  test("没锁屏：直接做，不碰锁屏", async () => {
    const { control, calls } = screen(false);
    expect(await withUnlockedScreen(control, async () => "done")).toBe("done");
    expect(calls).toEqual([]);
  });

  test("锁着屏：解锁 → 做 → 锁回去", async () => {
    const { control, calls } = screen(true);
    const result = await withUnlockedScreen(control, async () => {
      calls.push("work");
      return 42;
    });
    expect(result).toBe(42);
    expect(calls).toEqual(["unlock", "work", "lock"]);
  });

  test("做的时候出错也锁回去，错误照常抛出", async () => {
    const { control, calls } = screen(true);
    await expect(withUnlockedScreen(control, async () => { throw new Error("授权窗没出来"); })).rejects.toThrow("授权窗没出来");
    expect(calls).toEqual(["unlock", "lock"]);
  });

  test("解锁失败：不做、不锁，报出原因", async () => {
    const { control, calls } = screen(true, true, "密码不对");
    let ran = false;
    await expect(withUnlockedScreen(control, async () => { ran = true; })).rejects.toThrow("锁屏没解开：密码不对");
    expect(ran).toBe(false);
    expect(calls).toEqual(["unlock"]);
  });

  test("锁着屏又没存密码：不做", async () => {
    const { control, calls } = screen(true, false);
    await expect(withUnlockedScreen(control, async () => {})).rejects.toThrow("屏幕锁着");
    expect(calls).toEqual([]);
  });
});
