import { expect, test } from 'bun:test';
import { latestByAccount } from '../ui/src/work/publicationStatus';
import type { Publication } from '../server/types';

const publication = (id: string, status: Publication['status'], at: string): Publication => ({
  id, workId: 'wrk', versionN: 1, accountId: 'acc', platform: 'douyin', status,
  title: '标题', createdAt: at, updatedAt: at,
});

test('发布记录按账号只保留最新一条', () => {
  const newest = publication('pub_new', 'success', '2026-12-13T01:00:00Z');
  const older = publication('pub_old', 'failed', '2026-12-13T00:00:00Z');
  expect(latestByAccount([newest, older])).toEqual([newest]);
});
