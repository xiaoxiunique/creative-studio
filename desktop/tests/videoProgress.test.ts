import { expect, test } from 'bun:test';
import { videoProgress } from '../ui/src/work/videoProgress';

test('show submitted, actual agent activity and delivery checks instead of a storyboard countdown', () => {
  expect(videoProgress('chat', undefined, true)?.detail).toBe('正在提交…');
  const job = { kind: 'produce', status: 'running', log: ['正在制作视频 · codex'] } as const;
  expect(videoProgress(undefined, { ...job, log: [...job.log] }, false)?.step).toBe(1);
  expect(videoProgress(undefined, { ...job, log: ['正在检查成片'] }, true)?.step).toBe(2);
  expect(videoProgress(undefined, { ...job, status: 'done', log: [] }, true)).toBeUndefined();
});
