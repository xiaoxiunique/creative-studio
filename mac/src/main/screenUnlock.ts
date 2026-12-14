/// 锁着屏时要替人点鼠标的活（视频号续登录）：先用存的 Mac 登录密码解锁，做完马上锁回去。
/// 只锁回自己解开的；没锁屏就直接做。纯逻辑，系统那边的事走 ScreenControl（实现见 shell/screen-unlock）。
import type { ScreenControl } from "../ports";

export type { ScreenControl };

export async function withUnlockedScreen<T>(screen: ScreenControl, work: () => Promise<T>): Promise<T> {
  if (!screen.screenLocked()) return work();
  if (!screen.canUnlockScreen()) throw new Error("屏幕锁着，没存 Mac 登录密码，没法自动解锁");
  try {
    await screen.unlockScreen();
  } catch (error) {
    throw new Error(`锁屏没解开：${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return await work();
  } finally {
    await screen.lockScreen().catch(() => {});
  }
}
