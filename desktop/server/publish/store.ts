import { database } from '../db';
import { emit } from '../events';
import { newId } from '../ids';
import { transaction } from '../store';
import type { Account, AccountStatus, Publication, PublicationStatus, PublishPlatform, PublishVisibility } from '../types';

// Accounts and publications are plain JSON rows like the other collections, but they are not
// project-scoped, so they get their own tiny store instead of the generic Collection<Table>.
type Row = { data: string };

function selectAll<T>(table: string, clause = '', ...params: string[]): T[] {
  return database().query<Row, string[]>(`SELECT data FROM ${table} ${clause}`).all(...params).map(r => JSON.parse(r.data));
}

function put(table: string, item: { id: string }) {
  database().query(`INSERT INTO ${table}(data) VALUES (?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`)
    .run(JSON.stringify(item));
}

export function listAccounts(): Account[] {
  return selectAll<Account>('accounts', 'ORDER BY platform, seq');
}

export function getAccount(id: string): Account | undefined {
  return selectAll<Account>('accounts', 'WHERE id = ?', id)[0];
}

export function accountByPlatformUid(platform: PublishPlatform, uid: string): Account | undefined {
  return listAccounts().find(a => a.platform === platform && a.uid === uid);
}

export function saveAccount(input: {
  platform: PublishPlatform; uid: string; nickname: string; handle?: string | null;
  avatarUrl?: string | null; partition: string;
}): Account {
  const existing = accountByPlatformUid(input.platform, input.uid);
  const now = new Date().toISOString();
  const account: Account = {
    id: existing?.id ?? newId('acc'), platform: input.platform, uid: input.uid,
    nickname: input.nickname || existing?.nickname || input.uid,
    handle: input.handle ?? existing?.handle ?? null,
    avatarUrl: input.avatarUrl ?? existing?.avatarUrl ?? null,
    partition: input.partition,
    status: existing?.status ?? 'unchecked',
    detail: existing?.detail,
    checkedAt: existing?.checkedAt,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  put('accounts', account);
  emit({ type: 'account', id: account.id });
  return account;
}

export function updateAccountStatus(id: string, status: AccountStatus, detail?: string,
  profile?: { nickname?: string; avatarUrl?: string | null; handle?: string | null }): Account {
  const account = transaction(() => {
    const current = getAccount(id);
    if (!current) throw new Error(`未找到账号 ${id}`);
    const next: Account = {
      ...current, status, detail, checkedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      nickname: profile?.nickname?.trim() || current.nickname,
      avatarUrl: profile?.avatarUrl ?? current.avatarUrl,
      handle: profile?.handle ?? current.handle,
    };
    put('accounts', next);
    return next;
  });
  emit({ type: 'account', id });
  return account;
}

export function removeAccount(id: string): Account | undefined {
  const account = getAccount(id);
  if (!account) return;
  database().query('DELETE FROM accounts WHERE id = ?').run(id);
  emit({ type: 'account', id });
  return account;
}

export function listPublications(workId?: string): Publication[] {
  return workId
    ? selectAll<Publication>('publications', 'WHERE work_id = ? ORDER BY seq', workId)
    : selectAll<Publication>('publications', 'ORDER BY seq');
}

export function getPublication(id: string): Publication | undefined {
  return selectAll<Publication>('publications', 'WHERE id = ?', id)[0];
}

export function savePublication(input: {
  retryKey?: string;
  workId: string; versionN: number; accountId: string; platform: PublishPlatform; title: string; visibility?: PublishVisibility;
}): Publication {
  const now = new Date().toISOString();
  const publication: Publication = {
    id: newId('pub'), ...input, status: 'queued', url: null, createdAt: now, updatedAt: now,
  };
  put('publications', publication);
  emit({ type: 'publication', id: publication.id });
  return publication;
}

export function setPublicationStatus(id: string, patch: {
  status: PublicationStatus; url?: string | null; error?: string;
}): Publication {
  const current = getPublication(id);
  if (!current) throw new Error(`未找到发布记录 ${id}`);
  const next: Publication = { ...current, ...patch, updatedAt: new Date().toISOString() };
  put('publications', next);
  emit({ type: 'publication', id });
  return next;
}

/** Latest publication per account for a work; the phone and publish panel show these. */
export function publicationsForWork(workId: string): Publication[] {
  const latest = new Map<string, Publication>();
  for (const p of listPublications(workId)) latest.set(p.accountId, p);
  return [...latest.values()];
}
