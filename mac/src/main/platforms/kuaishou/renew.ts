import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { cookies, putBackCookies, saveCookies } from "../../browser/partition";
import { log } from "../../log";
import { startAuthClicker } from "../../wechatClicker";
import { OtherWechatAccount, PlatformError, sleep, type PlatformProfile } from "../common";
import { clickQuickLogin } from "../wechatLogin";
import { identify } from "./client";

/// 快手自动续登录：创作者中心的登录页没有微信登录，主站的有——`/thirdPart/wechat` 直接跳到微信登录页
/// （open.weixin.qq.com，应用名「快手」），点「微信快捷登录」，让授权助手去点微信弹出的「允许」。
/// 授权完回到 www.kuaishou.com，这时只有主站的登录态；再打开创作者中心，它凭 passToken 自动登录、种上
/// kuaishou.web.cp.api_st，认出还是这个快手号才算成。没成功时旧会话原样留着。要求同视频号：微信开着并已登录、Mac 没锁屏。

export const WECHAT_LOGIN = "https://www.kuaishou.com/thirdPart/wechat";
export const CREATOR_HOME = "https://cp.kuaishou.com/profile";

/** 微信登录回来、落在主站或直播站上了（`/thirdPart…` 还在跳转中）：该去创作者中心换它的登录态 */
export function backFromWechat(url: string): boolean {
  return /^https:\/\/(www|live)\.kuaishou\.com\//.test(url) && !url.includes("/thirdPart");
}

async function creatorToken(partition: string): Promise<string | null> {
  const list = await cookies(partition, "kuaishou.com");
  return list.find((c) => c.name === "kuaishou.web.cp.api_st" && c.value)?.value ?? null;
}

export function renew(account: Account): Promise<PlatformProfile> {
  return ports().page.withWorker(account, async (page) => {
    // 登进来的不是这个号时换回去，不让分区停在别人的号上
    const saved = await saveCookies(account.partition, ["kuaishou.com"]);
    const before = await creatorToken(account.partition);
    await ports().page.load(page, WECHAT_LOGIN);
    let status = "";
    // 助手先开着等授权窗，再点快捷登录
    const clicker = startAuthClicker((line) => {
      status = line;
      log.info("Renew", `${account.id} 授权助手：${line}`);
    }, "快手");
    try {
      if (!(await clickQuickLogin(page, 20_000))) throw PlatformError.failed("微信登录页没有出现「微信快捷登录」：电脑上的微信要开着并已登录");
      let openedCreator = false;
      const started = Date.now();
      while (Date.now() - started < 90_000) {
        await sleep(2000);
        if (!openedCreator) {
          if (!backFromWechat(ports().page.url(page))) continue;
          openedCreator = true;
          await ports().page.load(page, CREATOR_HOME);
        }
        const now = await creatorToken(account.partition);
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
