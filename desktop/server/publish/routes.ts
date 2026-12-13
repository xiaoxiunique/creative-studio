import { emit } from '../events';
import { body, HttpError, json, route } from '../http/router';
import { PUBLISH_PLATFORMS, type PublishPlatform } from '../types';
import { checkAccount, checkAllAccounts, importFromShushu, isChecking, loginAccount, removeAccountAndPartition } from './accounts';
import { bridgeStatus } from './bridge';
import { requestPublish } from './publish';
import { listAccounts, listPublications } from './store';
import { listImportable } from './import';

function platformOf(value: unknown): PublishPlatform {
  if (typeof value !== 'string' || !PUBLISH_PLATFORMS.includes(value as PublishPlatform))
    throw new HttpError(400, '请选择要登录的平台');
  return value as PublishPlatform;
}

export const publishRoutes = [
  route('GET', '/api/accounts/bridge', async () => json(await bridgeStatus())),
  route('GET', '/api/accounts', async () => json({
    canImport: listImportable().accounts.length > 0,
    accounts: listAccounts().map(account => ({ ...account, checking: isChecking(account.id) })),
    bridge: await bridgeStatus(),
  })),
  route('POST', '/api/accounts/login', async req => {
    const input = await body<{ platform?: string; accountId?: string }>(req);
    const platform = platformOf(input.platform);
    return json(await loginAccount(platform, typeof input.accountId === 'string' ? input.accountId : undefined));
  }),
  route('GET', '/api/accounts/importable', async () => json({ ...listImportable(), bridge: await bridgeStatus() })),
  route('POST', '/api/accounts/import', async req => {
    const input = await body<{ ids?: unknown }>(req);
    if (!Array.isArray(input.ids) || !input.ids.length || input.ids.some(x => typeof x !== 'string'))
      throw new HttpError(400, '请选择要导入的账号');
    const status = await bridgeStatus();
    if (!status.available) throw new HttpError(503, status.reason ?? '发布需要打开桌面客户端');
    return json(await importFromShushu(input.ids as string[]));
  }),
  route('POST', '/api/accounts/check-all', async () => json({ accounts: await checkAllAccounts(), bridge: await bridgeStatus() })),
  route('POST', '/api/accounts/:id/check', async (_req, { id }) => json(await checkAccount(id))),
  route('DELETE', '/api/accounts/:id', async (_req, { id }) => {
    await removeAccountAndPartition(id);
    emit({ type: 'account', id });
    return json({ ok: true });
  }),
  route('GET', '/api/works/:id/publications', (_req, { id }) => json(listPublications(id).reverse())),
  route('POST', '/api/works/:id/publish-to', async (req, { id }) => {
    const input = await body<{ versionN?: number; accountIds?: unknown; snapshot?: string; retryUncertain?: boolean; visibility?: unknown }>(req);
    if (!Number.isInteger(input.versionN)) throw new HttpError(400, '请选择要发布的版本');
    if (!Array.isArray(input.accountIds) || !input.accountIds.length || input.accountIds.some(x => typeof x !== 'string'))
      throw new HttpError(400, '请选择至少一个有效账号');
    if (input.visibility !== undefined && input.visibility !== 'public' && input.visibility !== 'private')
      throw new HttpError(400, '可见范围只能是公开或仅自己可见');
    const status = await bridgeStatus();
    if (!status.available) throw new HttpError(503, status.reason ?? '发布需要打开桌面客户端');
    const result = requestPublish(id, input.versionN!, input.accountIds as string[],
      { snapshot: input.snapshot, retryUncertain: input.retryUncertain === true, visibility: input.visibility as 'public' | 'private' | undefined });
    return json(result);
  }),
];
