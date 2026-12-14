import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { cookies, putBackCookies, saveCookies } from "../../browser/partition";
import { log } from "../../log";
import { startAuthClicker } from "../../wechatClicker";
import { OtherWechatAccount, PlatformError, sleep, type PlatformProfile } from "../common";
import { clickQuickLogin } from "../wechatLogin";
import { identify } from "./client";

/// 今日头条自动续登录：登录页的「微信登录」本来是弹窗打开 `passport/auth/wap_login`（固定地址，platform_app_id 1193
/// 是微信），这里直接在后台页打开它，跳到微信登录页（应用名「今日头条」），点「微信快捷登录」，让授权助手去点
/// 微信弹出的「允许」。授权完经 api.snssdk.com、sso.toutiao.com 中转（弹窗版停在中转页等关窗），再打开创作中心，
/// 换上新的 sessionid、认出还是这个头条号才算成。没成功时旧会话原样留着。要求同视频号：微信开着并已登录、Mac 没锁屏。

export const WECHAT_LOGIN = "https://mp.toutiao.com/passport/auth/wap_login/?aid=1231&type=sso&scopes=user_info"
  + "&next=https%3A%2F%2Fsso.toutiao.com%2Fauth%2Flogin_success%2F%3Fservice%3Dhttps%253A%252F%252Fmp.toutiao.com%252F"
  + "&platform_app_id=1193&platform=";
const HOME = "https://mp.toutiao.com/profile_v4/index";

/** 微信授权回来停在中转页上（弹窗版在这里等关窗）：该去创作中心了 */
export function backFromWechat(url: string): boolean {
  return /^https?:\/\/(sso\.toutiao\.com|api\.snssdk\.com)\/auth\/login_success/.test(url);
}

/** 这个微信还没绑定头条号：授权完头条让绑手机号注册新号 */
export function wechatNotBound(url: string): boolean {
  return url.startsWith("https://sso.toutiao.com/bind_mobile");
}

export const NOT_BOUND_MESSAGE = "这个微信还没绑定头条号：先用今日头条 App 扫码登录，在头条号的账号设置里绑定微信";

async function sessionToken(partition: string): Promise<string | null> {
  const list = await cookies(partition, "toutiao.com");
  return list.find((c) => c.name === "sessionid" && c.value)?.value ?? null;
}

export function renew(account: Account): Promise<PlatformProfile> {
  return ports().page.withWorker(account, async (page) => {
    // 登进来的不是这个号时换回去，不让分区停在别人的号上
    const saved = await saveCookies(account.partition, ["toutiao.com"]);
    const before = await sessionToken(account.partition);
    await ports().page.load(page, WECHAT_LOGIN);
    let status = "";
    // 助手先开着等授权窗，再点快捷登录
    const clicker = startAuthClicker((line) => {
      status = line;
      log.info("Renew", `${account.id} 授权助手：${line}`);
    }, "今日头条");
    try {
      if (!(await clickQuickLogin(page, 20_000))) throw PlatformError.failed("微信登录页没有出现「微信快捷登录」：电脑上的微信要开着并已登录");
      let openedHome = false;
      const started = Date.now();
      while (Date.now() - started < 90_000) {
        await sleep(2000);
        if (wechatNotBound(ports().page.url(page))) throw PlatformError.failed(NOT_BOUND_MESSAGE);
        const now = await sessionToken(account.partition);
        if (!now || now === before) continue;
        if (!openedHome) {
          openedHome = true;
          await ports().page.load(page, HOME);
        }
        const profile = await identify(page).catch(() => null);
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
