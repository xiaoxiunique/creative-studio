import { expect, test } from 'bun:test';
import { videoProgress } from '../ui/src/work/videoProgress';

const job = { kind: 'produce', status: 'running', log: ['制作 · 交给 codex 设计分镜与画面'] } as const;

test('whole-film feedback starts before the POST returns and survives reopening the work', () => {
  expect(videoProgress('motion', undefined, true)?.detail).toBe('正在提交…');
  expect(videoProgress(undefined, { ...job, status: 'queued', log: [] }, true)?.detail).toBe('在 Mac 上排队');
  expect(videoProgress(undefined, { ...job, log: [...job.log] }, true)?.title).toBe('正在重做全片');
});

test('does not jump back to submitting between completion and refreshing the version', () => {
  const done = { ...job, status: 'done' as const, log: [...job.log] };
  expect(videoProgress('motion', done, true, false)?.detail).toBe('正在提交…');
  expect(videoProgress('motion', done, true, true)?.detail).toBe('正在载入新版本…');
});

test('uses production milestones, not raw renderer output or a simulated percentage', () => {
  const log: string[] = [...job.log];
  const step = () => videoProgress(undefined, { ...job, log }, true)?.step;
  expect(step()).toBe(0);
  log.push('制作 · 正在设计画面 · 已起草 2/8 镜');
  expect(step()).toBe(1);
  expect(videoProgress(undefined, { ...job, log }, true)?.detail).toBe('正在设计画面 · 已起草 2/8 镜');
  log.push('制作 · 8 个镜头，正在准备婷婷', '制作 · 检查分镜关键帧');
  expect(step()).toBe(1);
  log.push('制作 · 正在逐帧渲染草稿', '制作 · rendering shot-2');
  expect(step()).toBe(2);
  log.push('制作 · 检查画面、文案和读音', '制作 · 画面通过');
  expect(step()).toBe(3);
});

test('finalizing, unrelated work and finished jobs do not show a redo spinner', () => {
  const final = videoProgress(undefined, { ...job, log: ['制作 · 正在逐帧渲染正式版'] }, true);
  expect(final?.title).toBe('正在定稿');
  expect(videoProgress(undefined, { ...job, kind: 'revise', log: [] }, true)).toBeUndefined();
  expect(videoProgress(undefined, { ...job, log: ['转写口播'] }, false)).toBeUndefined();
  for (const status of ['failed', 'done', 'cancelled'] as const)
    expect(videoProgress(undefined, { ...job, status, log: [...job.log] }, true)).toBeUndefined();
});

test('identifies a queued draft or final before any log lines arrive', () => {
  const queued = { ...job, status: 'queued' as const, log: [] };
  expect(videoProgress(undefined, { ...queued, videoAction: 'motion' }, false)?.title).toBe('正在制作视频');
  expect(videoProgress(undefined, { ...queued, videoAction: 'motion-final' }, true)?.final).toBe(true);
});

test('single-shot feedback keeps its scope through submission, rendering and review', () => {
  expect(videoProgress('motion-shot', undefined, true)?.title).toBe('正在重做这一镜');
  const log = ['制作 · 正在重新设计这一镜'];
  const progress = () => videoProgress(undefined, { ...job, videoAction: 'motion-shot', log }, true);
  expect(progress()?.single).toBe(true);
  expect(progress()?.detail).toBe('设计这一镜');
  log.push('制作 · 正在逐帧渲染这一镜');
  expect(progress()?.detail).toBe('渲染这一镜');
  log.push('制作 · 检查画面、文案和读音');
  expect(progress()?.step).toBe(2);
});

test('asset changes show their own task rather than restarting the full creative process', () => {
  const status = videoProgress(undefined, { ...job, videoAction: 'asset', log: ['制作 · 正在配音 1/3'] }, true);
  expect(status?.title).toBe('正在更新作品');
  expect(status?.detail).toBe('正在配音 1/3');
});
