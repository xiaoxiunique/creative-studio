import { randomUUID } from 'node:crypto';
import { BrowserWindow, session, type WebContents } from 'electron';
import { PlatformError, sleep, type AccountRef, type PlatformId } from './types';

/** Every account gets one persistent `persist:` partition. Login, checks and publishing all
 *  use that partition; cookies are never cleared or injected over an existing login. */
const chromeMajor = process.versions.chrome.split('.')[0];
export const USER_AGENT =
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;

export const COOKIE_DOMAIN: Record<PlatformId, string> = {
  xiaohongshu: 'xiaohongshu.com',
  douyin: 'douyin.com',
  channels: 'weixin.qq.com',
  kuaishou: 'kuaishou.com',
  weibo: 'weibo.com',
  bilibili: 'bilibili.com',
};

export const LOGIN_URL: Record<PlatformId, string> = {
  xiaohongshu: 'https://www.xiaohongshu.com/explore',
  douyin: 'https://creator.douyin.com/creator-micro/home',
  channels: 'https://channels.weixin.qq.com/platform/home',
  // 创作者中心登录页用二维码 / 手机号登录；主站 /thirdPart/wechat 在当前环境会回落到密码页，不作为默认入口。
  kuaishou: 'https://cp.kuaishou.com/',
  weibo: 'https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F',
  bilibili: 'https://member.bilibili.com/platform/home',
};

export const SESSION_COOKIES: Record<PlatformId, string[]> = {
  xiaohongshu: ['web_session'],
  douyin: ['sessionid', 'sessionid_ss'],
  channels: ['sessionid'],
  kuaishou: ['kuaishou.web.cp.api_st', 'kuaishou.server.webday7_st'],
  weibo: ['SUB'],
  bilibili: ['SESSDATA'],
};

export const SESSION_COOKIE_DOMAINS: Partial<Record<PlatformId, string[]>> = {
  weibo: ['weibo.com', 'sina.com.cn', 'weibo.cn'],
  kuaishou: ['kuaishou.com'],
};

export const newPartition = () => `persist:acct-${randomUUID()}`;

export interface Cookie {
  name: string; value: string; domain?: string; path?: string; secure?: boolean;
  httpOnly?: boolean; expirationDate?: number; hostOnly?: boolean;
}

const prepared = new Set<string>();
export function preparePartition(partition: string) {
  const ses = session.fromPartition(partition);
  if (prepared.has(partition)) return ses;
  ses.setUserAgent(USER_AGENT);
  prepared.add(partition);
  return ses;
}

export async function allCookies(partition: string): Promise<Cookie[]> {
  return (await preparePartition(partition).cookies.get({})) as Cookie[];
}

export async function cookies(partition: string, domain: string): Promise<Cookie[]> {
  return (await allCookies(partition)).filter(c => (c.domain ?? '').replace(/^\./, '').endsWith(domain));
}

export function cookieHeader(list: Cookie[]): string {
  const sorted = [...list].sort((a, b) => (b.domain ?? '').length - (a.domain ?? '').length);
  const seen = new Set<string>();
  return sorted.filter(c => !seen.has(c.name) && seen.add(c.name)).map(c => `${c.name}=${c.value}`).join('; ');
}

export async function platformCookieHeader(partition: string, platform: PlatformId): Promise<string> {
  return cookieHeader(await cookies(partition, COOKIE_DOMAIN[platform]));
}

export function cookieValue(header: string, name: string): string | null {
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name + '=')) return trimmed.slice(name.length + 1);
  }
  return null;
}

export async function flushCookies(partition: string) {
  await preparePartition(partition).cookies.flushStore().catch(() => {});
}

const SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict']);

interface ImportedCookie {
  name: string; value: string; domain?: string; hostOnly?: boolean; path?: string;
  httpOnly?: boolean; expirationDate?: number; sameSite?: string;
}

function parseHeader(text: string): ImportedCookie[] {
  const seen = new Set<string>();
  const result: ImportedCookie[] = [];
  for (const part of text.replace(/^cookie:\s*/i, '').split(/;|\n/)) {
    const trimmed = part.trim();
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const name = trimmed.slice(0, index).trim();
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({ name, value: trimmed.slice(index + 1).trim() });
  }
  return result;
}

/** 粘贴 Cookie：`name=value; …` 串，或浏览器扩展导出的 JSON 数组 / { cookies: [...] }。 */
export function parseCookieInput(text: string, platform: PlatformId): ImportedCookie[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return parseHeader(trimmed);
  let json: unknown;
  try { json = JSON.parse(trimmed); } catch { return []; }
  const list = Array.isArray(json) ? json : (json as { cookies?: unknown })?.cookies;
  if (!Array.isArray(list)) return [];
  const domains = [COOKIE_DOMAIN[platform], ...(SESSION_COOKIE_DOMAINS[platform] ?? [])];
  const result: ImportedCookie[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { name, value, domain, hostOnly, path, httpOnly, expirationDate, expires, sameSite } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name || typeof value !== 'string') continue;
    const host = typeof domain === 'string' ? domain.trim().toLowerCase() : '';
    if (host && !domains.some(d => host.replace(/^\./, '') === d || host.endsWith('.' + d))) continue;
    const expiry = Number(expirationDate ?? expires);
    const site = typeof sameSite === 'string' ? sameSite.toLowerCase() : '';
    result.push({
      name, value,
      ...(host ? { domain: host } : {}),
      ...(hostOnly === true ? { hostOnly: true } : {}),
      ...(typeof path === 'string' && path.startsWith('/') ? { path } : {}),
      ...(httpOnly === true ? { httpOnly: true } : {}),
      ...(Number.isFinite(expiry) && expiry > 0 ? { expirationDate: expiry } : {}),
      ...(SAME_SITE.has(site) ? { sameSite: site } : {}),
    });
  }
  return result;
}

/** 导入时照平台自己的写法放 Cookie；视频号网站写的是 channels.weixin.qq.com 的 host-only Cookie。 */
export async function importCookies(partition: string, platform: PlatformId, text: string): Promise<number> {
  const list = parseCookieInput(text, platform);
  const ses = preparePartition(partition);
  for (const cookie of list) {
    const host = cookie.domain?.replace(/^\./, '');
    const hostOnly = cookie.name.startsWith('__Host-') || cookie.hostOnly === true;
    const path = cookie.name.startsWith('__Host-' ) ? '/' : cookie.path ?? '/';
    const url = `https://${host ?? (platform === 'channels' ? 'channels.weixin.qq.com' : 'www.' + COOKIE_DOMAIN[platform])}${path}`;
    await ses.cookies.set({
      url, name: cookie.name, value: cookie.value, path,
      ...(host && !hostOnly ? { domain: '.' + host } : {}),
      secure: true, httpOnly: cookie.httpOnly ?? false,
      expirationDate: cookie.expirationDate ?? Date.now() / 1000 + 30 * 24 * 3600,
      sameSite: (cookie.sameSite as 'unspecified' | 'no_restriction' | 'lax' | 'strict') ?? 'no_restriction',
    }).catch(() => {});
  }
  await flushCookies(partition);
  return list.length;
}

export async function clearPartition(partition: string) {
  await preparePartition(partition).clearStorageData().catch(() => {});
}

export function hiddenWindow(partition: string, title: string): BrowserWindow {
  preparePartition(partition);
  const window = new BrowserWindow({
    show: false, width: 1280, height: 900, title,
    webPreferences: { partition, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.on('will-prevent-unload', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void contents.loadURL(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!/^(https?|about|data|blob):/.test(url)) event.preventDefault();
  });
  return window;
}

export async function targetIdOf(contents: WebContents): Promise<string> {
  const dbg = contents.debugger;
  const attached = dbg.isAttached();
  if (!attached) dbg.attach('1.3');
  try {
    const { targetInfo } = await dbg.sendCommand('Target.getTargetInfo');
    return targetInfo.targetId as string;
  } finally {
    if (!attached) dbg.detach();
  }
}

export async function loadPage(contents: WebContents, url: string, timeoutMs = 30_000): Promise<void> {
  const loading = contents.loadURL(url).catch((error: any) => {
    if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return;
    throw PlatformError.network(`页面打开失败：${error?.code ?? error?.message ?? error}`);
  });
  const timeout = sleep(timeoutMs).then(() => { throw PlatformError.network('页面加载超时'); });
  await Promise.race([loading, timeout]);
}

export async function evaluate<T = unknown>(contents: WebContents, body: string, args: Record<string, unknown> = {}): Promise<T> {
  return (await contents.executeJavaScript(`(async (args) => { ${body} })(${JSON.stringify(args)})`, true)) as T;
}

export async function waitFor(contents: WebContents, expression: string, timeoutMs = 15_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await contents.executeJavaScript(`Boolean(${expression})`, true)) return true;
    } catch { /* page is navigating */ }
    await sleep(300);
  }
  return false;
}

interface WorkerEntry {
  window: BrowserWindow; accountId: string; targetId: string; busy: boolean; lastUsedAt: number;
  idleTimer?: NodeJS.Timeout;
}

const workers = new Map<string, WorkerEntry>();
const queues = new Map<string, Promise<unknown>>();

export function exclusive<T>(accountId: string, body: () => Promise<T>): Promise<T> {
  const previous = queues.get(accountId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(body);
  queues.set(accountId, next.catch(() => {}));
  return next;
}

async function responsive(contents: WebContents, timeoutMs = 3_000): Promise<boolean> {
  const probe = contents.executeJavaScript('1', true).then(() => true, () => false);
  return Promise.race([probe, sleep(timeoutMs).then(() => false)]);
}

async function worker(account: AccountRef): Promise<WorkerEntry> {
  const entry = workers.get(account.id);
  if (entry && !entry.window.isDestroyed() && await responsive(entry.window.webContents)) return entry;
  if (entry && !entry.window.isDestroyed()) entry.window.destroy();
  const window = hiddenWindow(account.partition, `shizhen-worker-${account.id}`);
  window.setTitle(`后台页 · ${account.nickname}`);
  await loadPage(window.webContents, 'about:blank');
  const next: WorkerEntry = {
    window, accountId: account.id, targetId: await targetIdOf(window.webContents), busy: false, lastUsedAt: Date.now(),
  };
  window.on('closed', () => { if (workers.get(account.id)?.window === window) workers.delete(account.id); });
  workers.set(account.id, next);
  return next;
}

export function withWorker<T>(account: AccountRef, body: (contents: WebContents) => Promise<T>): Promise<T> {
  return exclusive(account.id, async () => {
    const entry = await worker(account);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.busy = true;
    try { return await body(entry.window.webContents); }
    finally {
      entry.busy = false;
      entry.lastUsedAt = Date.now();
      entry.idleTimer = setTimeout(() => {
        if (entry.busy || entry.window.isDestroyed() || entry.window.isVisible()) return;
        workers.delete(account.id);
        entry.window.destroy();
      }, 10 * 60_000);
    }
  });
}

export function workerTargetId(accountId: string): string | null {
  return workers.get(accountId)?.targetId ?? null;
}

export function showWorker(accountId: string, visible: boolean): boolean {
  const entry = workers.get(accountId);
  if (!entry || entry.window.isDestroyed()) return false;
  if (visible) entry.window.show();
  else entry.window.hide();
  return true;
}

export function closeWorker(accountId: string) {
  const entry = workers.get(accountId);
  if (!entry) return;
  workers.delete(accountId);
  if (!entry.window.isDestroyed()) entry.window.destroy();
}
