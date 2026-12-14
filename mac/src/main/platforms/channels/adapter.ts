import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import { cookies } from "../../browser/partition";
import { PlatformError, sleep, type PlatformProfile } from "../common";

/// 视频号（对照 Swift ChannelsSession）：只接入账号与登录态；网页结构变化时不把未知状态判成失效。

export type ChannelsState = { kind: "signedIn"; profile: PlatformProfile } | { kind: "signedOut" } | { kind: "unknown" };

const HOME = "https://channels.weixin.qq.com/platform/home";
const NO_NAME = "视频号账号";

export function isSignedInPage(path: string | null, text: string, attempt: number): boolean {
  return attempt > 1 && (path === "/platform" || (path?.startsWith("/platform/") ?? false)) && text.length > 20;
}

function firstMatch(pattern: RegExp, text: string): string | null {
  return text.match(pattern)?.[1] ?? null;
}

export function profileFromText(text: string, wxuin: string): PlatformProfile {
  const handle = firstMatch(/视频号ID\s*[:：]?\s*([A-Za-z0-9_-]+)/, text);
  const metrics: Record<string, number> = {};
  const posts = firstMatch(/(?:^|\n)视频\s*([\d,]+)(?:\n|$)/, text);
  if (posts) metrics.posts = Number(posts.replaceAll(",", ""));
  const followers = firstMatch(/(?:^|\n)关注者\s*([\d,]+)(?:\n|$)/, text);
  if (followers) metrics.followers = Number(followers.replaceAll(",", ""));
  return { uid: wxuin, nickname: nameNear(handle, text) ?? handle ?? NO_NAME, avatarUrl: null, handle, metrics, extra: {} };
}

function nameNear(handle: string | null, text: string): string | null {
  if (!handle) return null;
  const index = text.indexOf(handle);
  if (index < 0) return null;
  const lines = text.slice(0, index).split("\n").map((line) => line.trim()).reverse();
  return lines.find((line) => line && line.length < 40 && !line.includes("视频号ID") && line !== "申请认证") ?? null;
}

/** 看当前页面：会话 Cookie 和已登录的后台页都在才算登录 */
export async function inspect(page: PageHandle, partition: string): Promise<ChannelsState> {
  const list = await cookies(partition, "weixin.qq.com");
  const value = (name: string) => list.find((c) => c.name === name && c.value)?.value;
  const wxuin = value("wxuin");
  if (!value("sessionid") || !wxuin) return { kind: "signedOut" };
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = ports().page.url(page);
    const path = url ? new URL(url).pathname : null;
    if (path?.startsWith("/login")) return { kind: "signedOut" };
    let text: string | null = null;
    try {
      text = await ports().page.evaluateExpression(page, "document.body ? document.body.innerText : ''");
    } catch {
      text = null;
    }
    if (text !== null && isSignedInPage(path, text, attempt)) return { kind: "signedIn", profile: profileFromText(text, wxuin) };
    await sleep(1000);
  }
  return { kind: "unknown" };
}

export function check(account: Account): Promise<ChannelsState> {
  return ports().page.withWorker(account, async page => {
    await ports().page.load(page, HOME);
    return inspect(page, account.partition);
  });
}

/** 是不是同一个视频号：两边都有视频号 ID 就只比 ID（号改了名还是它）；没有时比名字，页面上读不出名字时只要登录成功就算。
 *  uid 取的是 wxuin，跟着扫码的那个微信走（管理员的微信也能扫），不能用来认账号 */
export function isSameAccount(account: { nickname: string; handle?: string | null }, profile: PlatformProfile): boolean {
  if (account.handle && profile.handle) return account.handle === profile.handle;
  const name = profile.nickname.trim();
  return name === NO_NAME || name === account.nickname.trim();
}

/** 认出是同一个号之后存哪个名字：按 ID 认出来、页面上有名字就用页面上的（号改过名），否则留着存的 */
export function nameOf(account: { nickname: string; handle?: string | null }, profile: PlatformProfile): string {
  const fresh = account.handle && profile.handle === account.handle && profile.nickname !== NO_NAME;
  return fresh ? profile.nickname : account.nickname;
}

export async function overview(account: Account): Promise<PlatformProfile> {
  const state = await check(account);
  if (state.kind === "signedOut") throw PlatformError.loginRequired();
  if (state.kind === "unknown") throw PlatformError.failed("视频号后台尚未加载出账号数据，请稍后重试");
  if (!isSameAccount(account, state.profile)) throw PlatformError.failed("当前视频号网页属于另一个视频号，请重新检测登录态");
  return { ...state.profile, uid: account.uid, nickname: account.nickname };
}
