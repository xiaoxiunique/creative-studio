import { HttpError } from '../http/router';
import type { Account, PublishPlatform } from '../types';
import { bridge, BridgeUnavailable, type BridgeAccount, type BridgeProfile } from './bridge';
import {
  accountByPlatformUid, getAccount, listAccounts, listPublications, removeAccount, saveAccount, updateAccountStatus,
} from './store';
import { listImportable } from './import';

const checking = new Set<string>();
export const isChecking = (id: string) => checking.has(id);

export function bridgeAccountOf(account: Account): BridgeAccount {
  return {
    id: account.id, platform: account.platform, uid: account.uid, partition: account.partition,
    nickname: account.nickname, handle: account.handle ?? null,
  };
}

function sameIdentity(platform: PublishPlatform, existing: Account, profile: BridgeProfile): boolean {
  if (existing.uid === profile.uid) return true;
  // 视频号的 wxuin 跟着扫码的微信走，认号看名字 / 视频号 ID
  return platform === 'channels'
    && (existing.handle && profile.handle ? existing.handle === profile.handle : existing.nickname === profile.nickname);
}

export async function loginAccount(platform: PublishPlatform, accountId?: string): Promise<Account> {
  const existing = accountId ? getAccount(accountId) : undefined;
  if (accountId && !existing) throw new HttpError(404, '未找到要重新登录的账号');
  let result;
  try {
    result = await bridge().login({ platform, relogin: existing ? bridgeAccountOf(existing) : null });
  } catch (e) {
    if (e instanceof BridgeUnavailable) throw new HttpError(503, e.message);
    throw new HttpError(409, (e as Error).message);
  }
  if (!result) throw new HttpError(409, '登录窗口已关闭，没有添加账号');
  if (existing && !sameIdentity(existing.platform, existing, result.profile))
    throw new HttpError(409, `登录的是「${result.profile.nickname}」，不是要重新登录的「${existing.nickname}」，请换账号扫码`);
  const account = saveAccount({
    platform: existing?.platform ?? platform,
    uid: existing?.uid ?? result.profile.uid,
    nickname: result.profile.nickname,
    handle: result.profile.handle,
    avatarUrl: result.profile.avatarUrl,
    partition: result.partition,
  });
  try { await checkAccount(account.id); } catch { /* keep the account; the list shows unchecked */ }
  return getAccount(account.id) ?? account;
}

export interface ImportResult {
  accounts: Account[];
  errors: Array<{ id: string; nickname?: string; error: string }>;
}

/** 从薯薯导入：只读读元数据，Electron 复制分区，然后按导入的分区重新检测。 */
export async function importFromShushu(ids: string[]): Promise<ImportResult> {
  const catalog = listImportable();
  if (!catalog.available) throw new HttpError(503, catalog.reason ?? '没有找到薯薯的数据');
  const wanted = new Set(ids);
  const result: ImportResult = { accounts: [], errors: [] };
  for (const id of wanted) {
    const source = catalog.accounts.find(a => a.id === id);
    if (!source) {
      result.errors.push({ id, error: '薯薯里没有这个账号' });
      continue;
    }
    if (accountByPlatformUid(source.platform, source.uid)) {
      result.errors.push({ id, nickname: source.nickname, error: '拾帧里已经有这个账号' });
      continue;
    }
    try {
      const { partition } = await bridge().importAccount({
        sourcePartition: source.partition, platform: source.platform, uid: source.uid,
      });
      const account = saveAccount({
        platform: source.platform, uid: source.uid, nickname: source.nickname,
        handle: source.handle, avatarUrl: source.avatarUrl, partition,
      });
      try { await checkAccount(account.id); } catch { /* 保留账号，列表会显示待检测 */ }
      result.accounts.push(getAccount(account.id) ?? account);
    } catch (e) {
      result.errors.push({ id, nickname: source.nickname, error: (e as Error).message });
    }
  }
  return result;
}

export async function checkAccount(id: string): Promise<Account> {
  const account = getAccount(id);
  if (!account) throw new HttpError(404, `未找到账号 ${id}`);
  if (checking.has(id)) return account;
  checking.add(id);
  try {
    let result;
    try {
      result = await bridge().check(bridgeAccountOf(account));
    } catch (e) {
      if (e instanceof BridgeUnavailable) throw new HttpError(503, e.message);
      const message = (e as Error).message;
      return updateAccountStatus(id, /登录/.test(message) ? 'expired' : 'error', message);
    }
    return updateAccountStatus(id, result.status, result.detail, result.profile);
  } finally {
    checking.delete(id);
  }
}

export async function checkAllAccounts(): Promise<Account[]> {
  const accounts = listAccounts();
  for (const account of accounts) await checkAccount(account.id).catch(() => {});
  return listAccounts();
}

export async function removeAccountAndPartition(id: string): Promise<void> {
  const account = getAccount(id);
  if (!account) throw new HttpError(404, `未找到账号 ${id}`);
  if (listPublications().some(p => p.accountId === id && (p.status === 'queued' || p.status === 'publishing')))
    throw new HttpError(409, '这个账号正在发布作品，等发布结束后再移除');
  try { await bridge().remove(account.partition, account.id); } catch { /* Electron may be closed; the row still goes away */ }
  removeAccount(id);
}

/** 参考薯薯的 6 小时节奏；没有 Electron 时静默跳过，状态留在原来那次检测。 */
export function startAccountChecks(intervalMs = 6 * 3600_000): () => void {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const accounts = listAccounts();
      if (!accounts.length) return;
      for (const account of accounts) await checkAccount(account.id).catch(() => {});
    } catch (e) {
      console.error('账号定时检测失败', e);
    }
  };
  const first = setTimeout(tick, 15_000);
  const timer = setInterval(tick, intervalMs);
  return () => { stopped = true; clearTimeout(first); clearInterval(timer); };
}
