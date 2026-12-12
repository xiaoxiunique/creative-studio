import type { PublishPlatform } from '../types';

export interface ImportedCookie {
  name: string; value: string; domain?: string; hostOnly?: boolean; path?: string;
  httpOnly?: boolean; expirationDate?: number; sameSite?: string;
}

export interface CookieSetDetails {
  url: string; name: string; value: string; domain?: string; path: string; secure: true;
  httpOnly: boolean; expirationDate: number;
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export const COOKIE_DOMAIN: Record<PublishPlatform, string> = {
  xiaohongshu: 'xiaohongshu.com',
  douyin: 'douyin.com',
  channels: 'weixin.qq.com',
  kuaishou: 'kuaishou.com',
  weibo: 'weibo.com',
  bilibili: 'bilibili.com',
};

/** 一条粘贴的 Cookie 写进分区时的参数；与薯薯 partition.ts 的 importTarget 对齐。 */
export function cookieSetDetails(cookie: ImportedCookie, platform: PublishPlatform, now = Date.now()): CookieSetDetails {
  const host = cookie.domain?.replace(/^\./, '');
  const hostOnly = cookie.name.startsWith('__Host-') || cookie.hostOnly === true;
  const path = cookie.name.startsWith('__Host-') ? '/' : cookie.path ?? '/';
  const defaultHost = platform === 'channels' ? 'channels.weixin.qq.com' : 'www.' + COOKIE_DOMAIN[platform];
  const domain = hostOnly ? undefined : host ? '.' + host : platform === 'channels' ? undefined : '.' + COOKIE_DOMAIN[platform];
  const site = cookie.sameSite === 'none' ? 'no_restriction' : cookie.sameSite;
  const sameSite = site === 'unspecified' || site === 'no_restriction' || site === 'lax' || site === 'strict'
    ? site : 'no_restriction';
  return {
    url: `https://${host ?? defaultHost}${path}`, name: cookie.name, value: cookie.value, path,
    ...(domain ? { domain } : {}),
    secure: true, httpOnly: cookie.httpOnly ?? false,
    expirationDate: cookie.expirationDate ?? now / 1000 + 30 * 24 * 3600,
    sameSite,
  };
}
