import { emit } from '../events';
import { body, HttpError, json, route } from '../http/router';
import { PUBLISH_PLATFORMS, type PublishPlatform } from '../types';
import { checkAccount, checkAllAccounts, isChecking, loginAccount, removeAccountAndPartition } from './accounts';
import { bridgeStatus } from './bridge';
import { requestPublish } from './publish';
import { listAccounts, listPublications } from './store';

function platformOf(value: unknown): PublishPlatform {
  if (typeof value !== 'string' || !PUBLISH_PLATFORMS.includes(value as PublishPlatform))
    throw new HttpError(400, '请选择要登录的平台');
  return value as PublishPlatform;
}

export const publishRoutes = [
  route('GET', '/api/accounts/bridge', async () => json(await bridgeStatus())),
  route('GET', '/api/accounts', async () => json({
    accounts: listAccounts().map(account => ({ ...account, checking: isChecking(account.id) })),
    bridge: await bridgeStatus(),
  })),
  route('POST', '/api/accounts/login', async req => {
    const input = await body<{ platform?: string; accountId?: string }>(req);
    const platform = platformOf(input.platform);
    return json(await loginAccount(platform, typeof input.accountId === 'string' ? input.accountId : undefined));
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
    const input = await body<{ versionN?: number; accountIds?: unknown; retryUncertain?: boolean }>(req);
    if (!Number.isInteger(input.versionN)) throw new HttpError(400, '请选择要发布的版本');
    if (!Array.isArray(input.accountIds) || !input.accountIds.length || input.accountIds.some(x => typeof x !== 'string'))
      throw new HttpError(400, '请选择至少一个有效账号');
    const status = await bridgeStatus();
    if (!status.available) throw new HttpError(503, status.reason ?? '发布需要打开桌面客户端');
    const result = requestPublish(id, input.versionN!, input.accountIds as string[],
      { retryUncertain: input.retryUncertain === true });
    return json(result);
  }),
];
