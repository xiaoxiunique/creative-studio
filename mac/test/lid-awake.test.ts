import { describe, expect, test } from "bun:test";
import { LidAwake, type SleepControl } from "../src/main/lidAwake";

function power(onBattery: boolean, disabled: boolean) {
  const sets: boolean[] = [];
  const state = { onBattery, disabled };
  const control: SleepControl = {
    onBattery: () => state.onBattery,
    sleepDisabled: async () => state.disabled,
    setSleepDisabled: async (on) => {
      sets.push(on);
      state.disabled = on;
    },
  };
  return { control, sets, state };
}

describe("合盖不休眠：开着且插电时禁止休眠，拔电恢复", () => {
  test("开着、插着电：禁止休眠", async () => {
    const { control, sets } = power(false, false);
    await new LidAwake(control).sync(true);
    expect(sets).toEqual([true]);
  });

  test("开着、拔了电：恢复休眠（系统或别人设的也改回来）", async () => {
    const { control, sets } = power(true, true);
    await new LidAwake(control).sync(true);
    expect(sets).toEqual([false]);
  });

  test("已经是该有的样子：不动", async () => {
    const { control, sets } = power(false, true);
    await new LidAwake(control).sync(true);
    expect(sets).toEqual([]);
  });

  test("系统偷偷改回了可休眠：下一轮再禁止", async () => {
    const { control, sets, state } = power(false, false);
    const lid = new LidAwake(control);
    await lid.sync(true);
    state.disabled = false;
    await lid.sync(true);
    expect(sets).toEqual([true, true]);
  });

  test("没开开关：别人设的禁止休眠不碰", async () => {
    const { control, sets } = power(false, true);
    await new LidAwake(control).sync(false);
    expect(sets).toEqual([]);
  });

  test("开过再关掉：恢复休眠", async () => {
    const { control, sets } = power(false, false);
    const lid = new LidAwake(control);
    await lid.sync(true);
    await lid.sync(false);
    expect(sets).toEqual([true, false]);
  });
});
