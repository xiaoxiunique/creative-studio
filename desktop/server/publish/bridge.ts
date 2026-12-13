import { existsSync, readFileSync } from 'node:fs';
import { dataFile } from '../paths';
import type { AccountStatus, PublishPlatform, PublishVisibility } from '../types';

/** The Electron main process owns browser partitions, so all account and publish work
 *  runs there. This module is the only Bun-side caller; tests replace it with fakes. */
export interface BridgeProfile {
  uid: string; nickname: string; avatarUrl?: string | null; handle?: string | null;
}

export interface BridgeAccount {
  id: string; platform: PublishPlatform; uid: string; partition: string; nickname: string; handle?: string | null;
}

export interface BridgePackage {
  workTitle: string; versionN: number; title: string; body: string; tags: string[];
  video: string; cover?: string | null;
  visibility?: PublishVisibility;
}

export interface BridgeLoginResult { profile: BridgeProfile; partition: string }
export interface BridgeCheckResult { status: AccountStatus; detail?: string; profile?: BridgeProfile }
export interface BridgePublishResult { id?: string | null; url?: string | null }

export interface BridgeImportResult { partition: string }

export interface LinkPage {
  text: string;
  images?: { src?: string; alt?: string }[];
  videos?: { src?: string; poster?: string; duration?: number; title?: string }[];
}

export interface PublishBridge {
  readLink?(account: BridgeAccount, url: string): Promise<LinkPage>;
  login(input: { platform: PublishPlatform; relogin?: BridgeAccount | null }): Promise<BridgeLoginResult | null>;
  importAccount(input: { sourcePartition: string; platform: PublishPlatform; uid: string }): Promise<BridgeImportResult>;
  check(account: BridgeAccount): Promise<BridgeCheckResult>;
  publish(account: BridgeAccount, pkg: BridgePackage): Promise<BridgePublishResult>;
  remove(partition: string, accountId?: string): Promise<void>;
}

export class BridgeUnavailable extends Error {}
export class BridgeError extends Error {
  constructor(message: string, public kind?: string) { super(message); }
}

interface Info { port: number; token: string }
const infoPath = () => dataFile('publish-bridge.json');

function info(): Info {
  if (!existsSync(infoPath())) throw new BridgeUnavailable('发布需要打开桌面客户端');
  try {
    const parsed = JSON.parse(readFileSync(infoPath(), 'utf8'));
    if (!Number.isInteger(parsed?.port) || typeof parsed?.token !== 'string') throw new Error('坏文件');
    return parsed;
  } catch {
    throw new BridgeUnavailable('发布需要打开桌面客户端');
  }
}

async function request<T>(path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  const { port, token } = info();
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (path === '/accounts/read-link') throw new BridgeUnavailable('未能通过桌面端账号读取页面');
    if ((e as Error).name === 'TimeoutError') throw new BridgeError('桌面客户端没有在预期时间内完成，可能仍在发布', 'timeout');
    throw new BridgeUnavailable('发布需要打开桌面客户端');
  }
  const data = await response.json().catch(() => ({} as Record<string, any>));
  if (!response.ok) throw new BridgeError(String(data?.error ?? `桌面客户端返回 ${response.status}`), data?.kind);
  return data as T;
}

export const liveBridge: PublishBridge = {
  readLink: (account, url) => request('/accounts/read-link', { account, url }),
  login: input => request('/login', input, 15 * 60_000),
  importAccount: input => request('/accounts/import', input, 30 * 60_000),
  check: account => request('/accounts/check', { account }),
  publish: (account, pkg) => request('/publish', { account, pkg }, 65 * 60_000),
  remove: async (partition, accountId) => { await request('/accounts/remove', { partition, accountId }); },
};

let override: PublishBridge | null | undefined;

export function setPublishBridgeForTest(bridge: PublishBridge | null) { override = bridge; }

export function bridge(): PublishBridge {
  return override === undefined ? liveBridge : override ?? (() => { throw new BridgeUnavailable('发布需要打开桌面客户端'); })();
}

export async function bridgeStatus(): Promise<{ available: boolean; reason?: string }> {
  if (override !== undefined) {
    return override ? { available: true } : { available: false, reason: '发布需要打开桌面客户端' };
  }
  try {
    await request<{ ok: boolean }>('/health', undefined, 1_500);
    return { available: true };
  } catch {
    return { available: false, reason: '发布需要打开桌面客户端' };
  }
}
