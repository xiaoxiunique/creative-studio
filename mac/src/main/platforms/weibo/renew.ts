import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import { cookies, putBackCookies, saveCookies } from "../../browser/partition";
import { log } from "../../log";
import { startAuthClicker } from "../../wechatClicker";
import { OtherWechatAccount, PlatformError, sleep, type PlatformProfile } from "../common";
import { clickQuickLogin } from "../wechatLogin";
import { identify } from "./client";

/// 微博自动续登录：打开微博的登录页，点下面的「微信登录」跳到微信登录页（应用名「微博平台」；地址带一次性的
/// state，只能从登录页点过去），点「微信快捷登录」，让授权助手去点微信弹出的「允许」。授权完回到 weibo.com、
/// 换上新的 SUB，认出还是这个微博号才算成。没成功时旧会话原样留着。要求同视频号：微信开着并已登录、Mac 没锁屏。

/** 不带 disp=popup：整页登录，授权完整页跳回 weibo.com（弹窗版要靠 opener 收尾） */
export const SIGNIN = "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F";
/** 登录页底部「微信登录」：点的是图标外面那层 span */
const WECHAT_ENTRY = `[...document.querySelectorAll("img")].find((i) => /wechat\\.png/.test(i.src))?.parentElement`;

async function sessionToken(partition: string): Promise<string | null> {
  const list = await cookies(partition, "weibo.com");
  return list.find((c) => c.name === "SUB" && c.value)?.value ?? null;
}

async function openWechatLogin(page: PageHandle, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (ports().page.url(page).startsWith("https://open.weixin.qq.com/")) return true;
    await ports().page.evaluateExpression(page, `${WECHAT_ENTRY}?.click()`).catch(() => {});
    await sleep(1500);
  }
  return false;
}

export function renew(account: Account): Promise<PlatformProfile> {
  return ports().page.withWorker(account, async (page) => {
    // 登进来的不是这个号时换回去，不让分区停在别人的号上
    const saved = await saveCookies(account.partition, ["weibo.com", "sina.com.cn", "weibo.cn"]);
    const before = await sessionToken(account.partition);
    await ports().page.load(page, SIGNIN);
    if (!(await openWechatLogin(page, 20_000))) throw PlatformError.failed("微博登录页上点「微信登录」没有跳到微信登录页");
    let status = "";
    // 助手先开着等授权窗，再点快捷登录
    const clicker = startAuthClicker((line) => {
      status = line;
      log.info("Renew", `${account.id} 授权助手：${line}`);
    }, "微博平台");
    try {
      if (!(await clickQuickLogin(page, 20_000))) throw PlatformError.failed("微信登录页没有出现「微信快捷登录」：电脑上的微信要开着并已登录");
      const started = Date.now();
      while (Date.now() - started < 90_000) {
        await sleep(2000);
        const now = await sessionToken(account.partition);
        if (!now || now === before) continue;
        const profile = await identify(account.partition).catch(() => null);
        if (!profile) continue;
        if (profile.uid !== account.uid) {
          await putBackCookies(account.partition, saved);
          throw new OtherWechatAccount(`授权登进来的是「${profile.nickname}」，不是「${account.nickname}」`);
        }
        // 新会话马上落盘，App 这时退出也不丢
        await ports().partition.flushCookies(account.partition);
        return profile;
      }
      throw PlatformError.failed(`90 秒内微信没有完成授权${status ? `（${status}）` : ""}`);
    } finally {
      clicker?.kill();
    }
  });
}
