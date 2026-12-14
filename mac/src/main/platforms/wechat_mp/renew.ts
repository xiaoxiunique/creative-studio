import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { log } from "../../log";
import { startAuthClicker } from "../../wechatClicker";
import { PlatformError, sleep, type PlatformProfile } from "../common";
import { clickQuickLoginInFrame } from "../wechatLogin";
import { MP, identify, tokenOf } from "./client";

/// 微信公众号自动续登录：打开公众号首页，点登录框（微信登录 iframe）里的「微信快捷登录」，让授权助手去点微信弹出的
/// 「微信公众平台 申请使用」的「允许」。一个微信管着几个号时会弹「选择账号登录」，点和这个账号同名的那个；
/// 进了后台（地址带 token）、认出还是这个号才算成。没成功时旧会话原样留着。要求同视频号：微信开着并已登录、Mac 没锁屏。

/** 「选择账号登录」里点和账号同名的那个；没弹返回 none，弹了但没有这个名字返回 missing */
const PICK_ACCOUNT = `
  const names = [...document.querySelectorAll(".section-item__nickname")].filter((e) => e.offsetParent);
  if (!names.length) return "none";
  const name = names.find((e) => e.textContent.trim() === args.nickname);
  if (!name) return "missing";
  name.closest(".section-item").click();
  return "picked";
`;

export function renew(account: Account): Promise<PlatformProfile> {
  return ports().page.withWorker(account, async (page) => {
    await ports().page.load(page, `${MP}/`);
    let status = "";
    // 助手先开着等授权窗，再点快捷登录
    const clicker = startAuthClicker((line) => {
      status = line;
      log.info("Renew", `${account.id} 授权助手：${line}`);
    }, "微信公众平台");
    try {
      if (!tokenOf(ports().page.url(page)) && !(await clickQuickLoginInFrame(page, 20_000))) {
        throw PlatformError.failed("公众号登录框里没有出现「微信快捷登录」：电脑上的微信要开着并已登录");
      }
      const started = Date.now();
      while (Date.now() - started < 90_000) {
        if (tokenOf(ports().page.url(page))) {
          const profile = await identify(page);
          if (profile) {
            if (profile.uid !== account.uid) throw PlatformError.failed(`登进来的是「${profile.nickname}」，不是「${account.nickname}」`);
            // 新会话马上落盘，App 这时退出也不丢
            await ports().partition.flushCookies(account.partition);
            return profile;
          }
        } else {
          const picked = await ports().page.evaluate<string>(page, PICK_ACCOUNT, { nickname: account.nickname }).catch(() => "none");
          if (picked === "missing") throw PlatformError.failed(`「选择账号登录」里没有「${account.nickname}」：这个微信可能已经不是它的管理员`);
        }
        await sleep(2000);
      }
      throw PlatformError.failed(`90 秒内微信没有完成授权${status ? `（${status}）` : ""}`);
    } finally {
      clicker?.kill();
    }
  });
}
