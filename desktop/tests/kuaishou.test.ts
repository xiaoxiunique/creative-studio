import { expect, test } from 'bun:test';
import { identifyKuaishouWithCookie, type KuaishouDeps } from '../server/publish/kuaishou';

const cookie = 'userId=3369432401; kuaishou.web.cp.api_st=token; kuaishou.web.cp.api_ph=ph';
const deps = (fetchImpl: typeof fetch): KuaishouDeps => ({
  fetch: fetchImpl,
  sig3: async () => 'sig',
  error: (kind, message) => Object.assign(new Error(message ?? kind), { kind }),
});

test('快手检测遇到登录失效要上抛，不能假装有效', async () => {
  const fetchImpl = (async (url: string) => {
    if (String(url).includes('/home/userInfo')) return new Response(JSON.stringify({ result: 109, message: '登录失效' }), { status: 200 });
    return new Response(JSON.stringify({ result: 1, data: { photoList: [] } }), { status: 200 });
  }) as unknown as typeof fetch;
  await expect(identifyKuaishouWithCookie(cookie, deps(fetchImpl))).rejects.toMatchObject({ kind: 'loginRequired' });
});
