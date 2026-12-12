import type { PublishPlatform } from '../types';

/** Platform-specific presentation rules for one package. The Electron adapters import
 *  the same helpers, so the phone, the desktop UI and the uploader agree on limits. */
export const PRIVATE_PLATFORMS: PublishPlatform[] = ['douyin'];

export const PLATFORM_LABEL: Record<PublishPlatform, string> = {
  xiaohongshu: '小红书', douyin: '抖音', channels: '视频号', kuaishou: '快手', weibo: '微博', bilibili: '哔哩哔哩',
};

export interface PackageText { title: string; body: string; tags: string[] }

export function channelsAccountMismatch(
  account: { nickname: string; handle?: string | null },
  profile: { nickname: string; handle?: string | null },
): string | undefined {
  if (account.handle && profile.handle)
    return account.handle === profile.handle ? undefined
      : `当前视频号网页属于另一个视频号「${profile.nickname}」，不是「${account.nickname}」，请重新登录`;
  const name = profile.nickname.trim();
  if (!name || name === '视频号账号' || name === account.nickname.trim()) return undefined;
  return `当前视频号网页属于另一个视频号「${name}」，不是「${account.nickname}」，请重新登录`;
}

const cut = (text: string, max: number) => [...text.trim()].slice(0, max).join('');

export function hashtags(tags: string[]): string {
  return tags.map(tag => '#' + tag).join(' ');
}

/** 视频号的短标题只收文字、数字、空格和书名号、引号、冒号、加号、问号、百分号、摄氏度。
 *  别的符号换成空格；换完不到 6 个字就不填。 */
export function cleanShortTitle(title: string): string | null {
  const cleaned = title.replace(/[^\p{L}\p{N}\s《》“”"‘’'：:+＋？?%％℃]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...cleaned].length >= 6 ? [...cleaned].slice(0, 16).join('') : null;
}

export interface PlatformDraft {
  /** 标题 */
  title: string;
  /** 正文（微博 / 小红书 / 抖音 / 快手 / 视频号用） */
  body: string;
  /** B 站标签 */
  tags: string[];
  /** 视频号短标题 */
  shortTitle: string | null;
}

export function draftFor(platform: PublishPlatform, pkg: PackageText): PlatformDraft {
  const tags = pkg.tags.map(tag => tag.trim().replace(/^#+/, '')).filter(Boolean);
  const appended = [pkg.body.trim(), hashtags(tags)].filter(Boolean).join('\n\n');
  switch (platform) {
    case 'xiaohongshu':
      return { title: cut(pkg.title, 20), body: appended.slice(0, 1000), tags, shortTitle: null };
    case 'douyin':
      return { title: cut(pkg.title, 30), body: appended.slice(0, 1000), tags, shortTitle: null };
    case 'channels':
      return { title: cut(pkg.title, 16), body: appended.slice(0, 1000), tags, shortTitle: cleanShortTitle(pkg.title) };
    case 'kuaishou':
      return { title: cut(pkg.title, 30), body: [pkg.title.trim(), appended].filter(Boolean).join('\n\n').slice(0, 200), tags, shortTitle: null };
    case 'weibo':
      return { title: cut(pkg.title, 30), body: [pkg.title.trim(), appended].filter(Boolean).join('\n').slice(0, 2000), tags, shortTitle: null };
    case 'bilibili':
      return {
        title: cut(pkg.title, 80), body: pkg.body.trim().slice(0, 2000),
        tags: tags.length ? tags.slice(0, 10) : ['日常'], shortTitle: null,
      };
  }
}

/** Config errors that are cheaper to catch before opening the uploader. */
export function checkPackage(platform: PublishPlatform, draft: PlatformDraft): string | undefined {
  if (!draft.title.trim() && platform !== 'weibo') return '标题不能为空';
  if (!draft.body.trim()) return '正文不能为空';
  if (platform === 'bilibili' && !draft.tags.length) return '哔哩哔哩至少要一个标签';
  return;
}
