import { expect, test } from 'bun:test';
import { pollAfterVerify } from '../server/publish/douyinVerify';

test('抖音验证框关掉后补点发布，不空等 10 分钟', async () => {
  let clock = 0;
  let reclicked = 0;
  const result = await pollAfterVerify({
    now: () => clock,
    deadline: 60_000,
    async next(ms) { clock += ms; return clock >= 30_000 ? 'created' : null; },
    async verifyVisible() { return clock < 5_000; },
    async reclick() { reclicked += 1; },
  });
  expect(result).toBe('created');
  expect(reclicked).toBe(1);
});

test('验证框一直开着时不补点，超时后报错', async () => {
  let clock = 0;
  let reclicked = 0;
  await expect(pollAfterVerify({
    now: () => clock,
    deadline: 3_000,
    async next(ms) { clock += ms; return null; },
    async verifyVisible() { return true; },
    async reclick() { reclicked += 1; },
  })).rejects.toThrow('10 分钟');
  expect(reclicked).toBe(0);
});

test('抖音发布适配器使用轮询补点而不是一次等满', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(import.meta.dir, '..', 'electron/accounts/platforms/douyin.ts'), 'utf8');
  expect(source).toContain('pollAfterVerify');
});
