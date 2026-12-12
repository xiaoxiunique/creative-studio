import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { channelsAccountMismatch } from '../server/publish/targets';

test('视频号发布前核对账号身份，并带弹窗与静默超时', () => {
  const source = readFileSync(join(import.meta.dir, '..', 'electron/accounts/platforms/channels.ts'), 'utf8');
  expect(source).toContain('inspectChannels(contents');
  expect(source).toContain('channelsAccountMismatch');
  expect(source).toContain('answerDialogsUntil');
  expect(source).toContain('120_000');
  expect(source).toContain('8_000');
});

test('视频号身份不一致返回明确错误', () => {
  expect(channelsAccountMismatch({ nickname: '全占说', handle: 'sph1' }, { nickname: '全占说', handle: 'sph1' })).toBeUndefined();
  expect(channelsAccountMismatch({ nickname: '全占说', handle: 'sph1' }, { nickname: '另一个号', handle: 'sph2' }))
    .toContain('另一个视频号');
  expect(channelsAccountMismatch({ nickname: '全占说', handle: null }, { nickname: '全占说', handle: 'sph1' })).toBeUndefined();
});
