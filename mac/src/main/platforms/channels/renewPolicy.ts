/// 视频号自动续登录什么时候做：服务器那边从登录起约 24 小时作废（Cookie 自己写的是一年多，访问后台也不续期），
/// 所以登录满 22 小时就趁还有效重新授权一次，留出发布上传的时间；已经失效的马上续。没续成隔 30 分钟再试，连着 3 次不成就停，等人手动登录。
/// 锁屏时不续：授权助手要真点一下鼠标，锁着屏点不动，白白用掉次数（解锁时失败次数清零，见 store）。
/// 设置里存了 Mac 登录密码（canUnlock）就不受锁屏限制：先自动解锁、续完再锁回去（见 screenUnlock）。
/// 检测发现已经退出登录、屏幕又解锁着（或能自动解锁），就再续一次，不管之前失败了几次。
/// 快手、微博、今日头条、微信公众号也用电脑上的微信续（网站的微信登录，见各平台的 renew），但会话不会一天就作废，只在退出登录后续，不提前续。

import type { CheckResult, CheckTrigger, PlatformId } from "@shared/types";

/** 能自动续登录的平台：抖音用短信验证码（手机 App 上填），其它用电脑上的微信 */
export const canRenew = (platform: PlatformId) => (["channels", "kuaishou", "weibo", "toutiao", "wechat_mp", "douyin"] as PlatformId[]).includes(platform);

/** 续登录要不要屏幕解锁：微信授权要真点鼠标；抖音的短信登录只在后台页里填表，锁着屏也行 */
export const needsScreen = (platform: PlatformId) => platform !== "douyin";

/** 趁会话还有效提前续（视频号约 24 小时作废）；其它平台只在退出登录后续 */
export const renewsAhead = (platform: PlatformId) => platform === "channels";

export const RENEW_AFTER_MS = 22 * 3600_000;
export const RETRY_MS = 30 * 60_000;
export const MAX_FAILURES = 3;

export interface RenewState {
  /** 最近一次登录成功（手动或自动续）的时间；不知道就是 null */
  loginAt: number | null;
  expired: boolean;
  failures: number;
  lastFailureAt: number | null;
  /** 屏幕锁着 */
  locked: boolean;
  /** 锁屏能自动解开（存了 Mac 登录密码） */
  canUnlock: boolean;
}

export function renewDue(state: RenewState, now: number): boolean {
  if (state.locked && !state.canUnlock) return false;
  if (state.failures >= MAX_FAILURES) return false;
  if (state.lastFailureAt !== null && now - state.lastFailureAt < RETRY_MS) return false;
  return state.expired || (state.loginAt !== null && now - state.loginAt >= RENEW_AFTER_MS);
}

/** 一次检测的结果是「已退出登录」时要不要马上续一次；续登录自己记的那笔（trigger login）不算 */
export function renewOnExpiredCheck(result: CheckResult, trigger: CheckTrigger, locked: boolean, canUnlock: boolean): boolean {
  return result === "expired" && trigger !== "login" && (!locked || canUnlock);
}
