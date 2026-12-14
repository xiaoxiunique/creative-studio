import { expect, test } from 'bun:test';
import type { Job } from '../server/types';
import { videoProgress } from '../ui/src/work/videoProgress';

test('show submitted, the current stage and delivery checks instead of a storyboard countdown', () => {
  expect(videoProgress('chat', undefined, true)?.detail).toBe('正在提交…');
  const job: Pick<Job, 'kind' | 'status' | 'log' | 'stage'> = { kind: 'produce', status: 'running', log: ['正在制作视频 · codex'], stage: { label: '写稿', step: 0, total: 5 } };
  expect(videoProgress(undefined, { ...job, log: [...job.log] }, false)?.step).toBe(0);
  expect(videoProgress(undefined, { ...job, stage: { label: '检查', step: 4, total: 5 } }, true)?.detail).toBe('检查');
  expect(videoProgress(undefined, { ...job, status: 'done', log: [] }, true)).toBeUndefined();
});
