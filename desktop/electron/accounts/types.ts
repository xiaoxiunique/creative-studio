export type PlatformId = 'xiaohongshu' | 'douyin' | 'channels' | 'kuaishou' | 'weibo' | 'bilibili';

export const PLATFORMS: PlatformId[] = ['xiaohongshu', 'douyin', 'channels', 'kuaishou', 'weibo', 'bilibili'];

export type CheckStatus = 'ok' | 'expired' | 'verify' | 'banned' | 'error';

export interface Profile {
  uid: string;
  nickname: string;
  avatarUrl: string | null;
  handle: string | null;
}

export interface AccountRef {
  id: string;
  platform: PlatformId;
  uid: string;
  partition: string;
  nickname: string;
  handle?: string | null;
}

export type PublishVisibility = 'public' | 'private';

export interface PackageInput {
  workTitle: string;
  versionN: number;
  title: string;
  body: string;
  tags: string[];
  video: string;
  cover?: string | null;
  visibility?: PublishVisibility;
}

export interface PublishOutcome {
  id?: string | null;
  url?: string | null;
}

export type PlatformErrorKind =
  | 'unsupported' | 'loginRequired' | 'rateLimited' | 'riskVerification' | 'accountBanned' | 'network' | 'failed';

export class PlatformError extends Error {
  readonly kind: PlatformErrorKind;
  constructor(kind: PlatformErrorKind, message?: string) {
    super(message ?? DEFAULT_MESSAGE[kind]);
    this.kind = kind;
  }
  static failed = (message: string) => new PlatformError('failed', message);
  static network = (message?: string) => new PlatformError('network', message);
  static loginRequired = () => new PlatformError('loginRequired');
  static risk = () => new PlatformError('riskVerification');
}

const DEFAULT_MESSAGE: Record<PlatformErrorKind, string> = {
  unsupported: '该平台暂不支持此功能',
  loginRequired: '登录已失效，请重新登录',
  rateLimited: '操作太频繁，请稍后再试',
  riskVerification: '平台要求安全验证，请在平台页面里完成验证后重试',
  accountBanned: '账号已被平台限制',
  network: '网络连接失败，请检查网络后重试',
  failed: '操作失败',
};

export const isPlatformError = (error: unknown): error is PlatformError => error instanceof PlatformError;
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
