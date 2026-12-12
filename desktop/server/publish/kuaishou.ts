import type { PublishPlatform } from '../types';

/** 快手创作者中心的纯协议部分；Electron 适配器提供 Cookie、签名和错误类型。 */
export const KUAISHOU_BASE = 'https://cp.kuaishou.com';
export const KUAISHOU_SID = 'kuaishou.web.cp.api';
export const KUAISHOU_PH_KEY = `${KUAISHOU_SID}_ph`;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type KuaishouErrorKind = 'loginRequired' | 'network' | 'failed' | 'rateLimited' | 'riskVerification' | 'accountBanned';
export interface KuaishouDeps {
  fetch?: typeof fetch;
  sig3: (raw: string) => Promise<string>;
  error: (kind: KuaishouErrorKind, message?: string) => Error;
}

export interface KuaishouProfile {
  uid: string; nickname: string; avatarUrl: string | null; handle: string | null;
  metrics?: Record<string, number>;
}

export function cookieValue(header: string, name: string): string | null {
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name + '=')) return trimmed.slice(name.length + 1);
  }
  return null;
}

export function profileFromHome(data: Record<string, any>, uid: string): KuaishouProfile {
  const user = data.coreUserInfo ?? data.user ?? data.userInfo ?? data;
  return {
    uid,
    nickname: String(user.userName ?? user.nickname ?? user.name ?? `快手用户 ${uid}`),
    avatarUrl: typeof (user.headUrl ?? user.avatar ?? user.avatarUrl) === 'string'
      ? (user.headUrl ?? user.avatar ?? user.avatarUrl) : null,
    handle: user.userName ? String(user.userName) : uid,
    metrics: { posts: Number(user.photoCount ?? user.postCount ?? 0) },
  };
}

export async function cpPost(
  cookie: string, path: string, body: Record<string, unknown> = {}, sign = true,
  referer = `${KUAISHOU_BASE}/article/comment`, deps: KuaishouDeps,
): Promise<Record<string, any>> {
  const ph = cookieValue(cookie, KUAISHOU_PH_KEY);
  if (!ph) throw deps.error('loginRequired', '登录已失效，请重新登录');
  const raw = JSON.stringify({ ...body, [KUAISHOU_PH_KEY]: ph });
  const url = KUAISHOU_BASE + path + (sign ? `${path.includes('?') ? '&' : '?'}__NS_sig3=${await deps.sig3(raw)}` : '');
  const response = await (deps.fetch ?? fetch)(url, {
    method: 'POST', body: raw,
    headers: {
      'User-Agent': UA, Accept: 'application/json', Origin: KUAISHOU_BASE, Referer: referer,
      'Content-Type': 'application/json;charset=UTF-8', Cookie: cookie,
    },
    signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw deps.error('network', '网络连接失败，请检查网络后重试'); });
  if (response.status === 401 || response.status === 403) throw deps.error('loginRequired', '登录已失效，请重新登录');
  let data: Record<string, any>;
  try { data = await response.json() as Record<string, any>; } catch {
    throw deps.error('failed', `快手接口返回非 JSON（HTTP ${response.status}）`);
  }
  const result = Number(data.result);
  if (result === 109) throw deps.error('loginRequired', '登录已失效，请重新登录');
  if (result === 500002) throw deps.error('failed', `快手签名校验失败：${data.message ?? 'SIGN_ERROR'}`);
  if (result !== 1) throw deps.error('failed', `快手接口失败：${data.message ?? data.error_msg ?? `result=${data.result ?? '无'}`}`);
  return data;
}

/** 读作品列表第一页；登录失效、风控和接口错误都要上抛，不能当成「没问题」。 */
export async function photoPage(cookie: string, deps: KuaishouDeps): Promise<Record<string, any>> {
  const payload = await cpPost(cookie, '/rest/cp/creator/comment/photoList', { pcursor: '' }, true, undefined, deps);
  return payload.data && typeof payload.data === 'object' ? payload.data : {};
}

export async function identifyKuaishouWithCookie(cookie: string, deps: KuaishouDeps): Promise<KuaishouProfile | null> {
  const uid = cookieValue(cookie, 'userId') ?? cookieValue(cookie, 'bUserId');
  if (!uid || !cookieValue(cookie, KUAISHOU_SID + '_st')) return null;
  const home = (await cpPost(cookie, '/rest/cp/creator/pc/home/userInfo', {}, true, `${KUAISHOU_BASE}/profile`, deps)).data ?? {};
  const page = await photoPage(cookie, deps);
  const profile = profileFromHome(home, uid);
  if (page.total !== undefined) profile.metrics = { ...profile.metrics, posts: Number(page.total) || 0 };
  return profile;
}
