import { ports, type PageHandle } from "../../ports";
import { sleep } from "./common";

/// 网站的「微信登录」都跳到同一个微信登录页（open.weixin.qq.com/connect/qrconnect）：电脑上的微信开着并已登录时，
/// 页面上有「微信快捷登录」，点了微信弹「<应用名> 申请使用」，授权助手去点「允许」。快手、微博的续登录共用这里。

/** 微信登录页上有两个快捷登录按钮，只认显示着的那个 */
const VISIBLE_BUTTON = `[...document.querySelectorAll(".js_quick_login_btn")].find((b) => b.offsetParent)`;

/** 等微信登录页上的「微信快捷登录」出现并点它；没出现（微信没开、没登录）返回 false */
export async function clickQuickLogin(page: PageHandle, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await ports().page.evaluateExpression<boolean>(page, `Boolean(${VISIBLE_BUTTON})`).catch(() => false)) {
      await ports().page.evaluateExpression(page, `${VISIBLE_BUTTON}.click()`);
      return true;
    }
    await sleep(1000);
  }
  return false;
}

/** 同上，按钮在页面里嵌的微信登录框（open.weixin.qq.com 的 iframe）里：公众号首页就是这样 */
export async function clickQuickLoginInFrame(page: PageHandle, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    for (const frame of ports().page.frames(page)) {
      if (!frame.url.startsWith("https://open.weixin.qq.com/")) continue;
      if (await frame.evaluate<boolean>(`Boolean(${VISIBLE_BUTTON})`).catch(() => false)) {
        await frame.evaluate(`${VISIBLE_BUTTON}.click()`);
        return true;
      }
    }
    await sleep(1000);
  }
  return false;
}
