import type { Account } from "@shared/types";
import { ports, type FrameHandle, type PageHandle } from "../../../ports";
import { cookies, restoreCookies } from "../../browser/partition";
import { log } from "../../log";
import { startAuthClicker } from "../../wechatClicker";
import { OtherWechatAccount, PlatformError, sleep, type PlatformProfile } from "../common";
import { inspect, isSameAccount } from "./adapter";

/// 视频号自动续登录：在账号自己的后台页打开登录页（已登录时也会显示），点微信登录框里的「微信快捷登录」，
/// 让授权助手去点微信弹出的「允许」，等换上新的 sessionid 并回到后台、认出还是这个视频号才算成。
/// 没成功时旧会话原样留着：授权进来的是别的号（电脑上的微信不是这个号）时，分区里的 Cookie 换回续之前的。要求电脑上的微信开着并已登录、Mac 没锁屏（助手要真点一下鼠标）。

const LOGIN = "https://channels.weixin.qq.com/login.html";
/** 登录框里有两个快捷登录按钮，一个藏在二维码区域里，只认显示着的那个 */
const VISIBLE_BUTTON = `[...document.querySelectorAll(".js_quick_login_btn")].find((b) => b.offsetParent)`;

async function sessionId(partition: string): Promise<string | null> {
  const list = await cookies(partition, "weixin.qq.com");
  return list.find((c) => c.name === "sessionid" && c.value)?.value ?? null;
}

/** 微信登录框（open.weixin.qq.com 的 iframe）里显示着的快捷登录按钮 */
async function quickLoginFrame(page: PageHandle, timeoutMs: number): Promise<FrameHandle | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    for (const frame of ports().page.frames(page)) {
      if (!frame.url.startsWith("https://open.weixin.qq.com/")) continue;
      const shown = await frame.evaluate(`Boolean(${VISIBLE_BUTTON})`).catch(() => false);
      if (shown) return frame;
    }
    await sleep(1000);
  }
  return null;
}

export function renew(account: Account): Promise<PlatformProfile> {
  return ports().page.withWorker(account, async page => {
    const before = await sessionId(account.partition);
    const saved = await cookies(account.partition, "weixin.qq.com");
    await ports().page.load(page, LOGIN);
    const frame = await quickLoginFrame(page, 20_000);
    if (!frame) throw PlatformError.failed("登录页没有出现「微信快捷登录」：电脑上的微信要开着并已登录");
    let status = "";
    const clicker = startAuthClicker((line) => {
      status = line;
      log.info("Renew", `${account.id} 授权助手：${line}`);
    });
    try {
      await frame.evaluate(`${VISIBLE_BUTTON}.click()`);
      const started = Date.now();
      while (Date.now() - started < 90_000) {
        await sleep(2000);
        const now = await sessionId(account.partition);
        const url = ports().page.url(page);
        if (!now || now === before || !url.includes("/platform")) continue;
        const state = await inspect(page, account.partition);
        if (state.kind !== "signedIn") continue;
        if (!isSameAccount(account, state.profile)) {
          await restoreCookies(account.partition, "weixin.qq.com", saved);
          throw new OtherWechatAccount(`授权登进来的是「${state.profile.nickname}」，不是「${account.nickname}」`);
        }
        // 新会话马上落盘，App 这时退出也不丢
        await ports().partition.flushCookies(account.partition);
        return state.profile;
      }
      throw PlatformError.failed(`90 秒内微信没有完成授权${status ? `（${status}）` : ""}`);
    } finally {
      clicker?.kill();
    }
  });
}
