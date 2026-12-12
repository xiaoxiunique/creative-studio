import { expect, test } from 'bun:test';
import type { Job } from '../server/types';
import { videoActivity } from '../ui/src/shell/activity';

const now = Date.now();
const works = [{ id: 'one', projectId: 'free', title: '十年', currentVersion: null },
  { id: 'two', projectId: 'other', title: '个人创作', currentVersion: 1 }];
const job: Job = { id: 'a', workId: 'one', createdAt: new Date(now).toISOString(),
  kind: 'produce', videoAction: 'motion', log: ['制作 · 交给 codex 设计分镜与画面'], status: 'running' };

test('sidebar shows a real production stage across spaces, running before queued', () => {
  const list = videoActivity([{ ...job, workId: 'two', id: 'b', status: 'queued' }, job], works, now);
  expect(list.map(row => row.work.projectId)).toEqual(['free', 'other']);
  expect(list[0].detail).toBe('设计分镜');
  expect(list[0].progress?.step).toBe(0);
  expect(list[1].detail).toBe('在 Mac 上排队');
  const drawing = { ...job, log: ['制作 · 正在设计画面 · 已规划 12 镜'] };
  expect(videoActivity([drawing], works, now)[0].detail).toBe('画面 · 已规划 12 镜');
  const changed = { ...job, workId: 'two', log: ['制作 · 正在逐帧渲染草稿'] };
  expect(videoActivity([changed], works, now)[0]).toMatchObject({ title: '正在重做全片', detail: '渲染草稿' });
});

test('non-motion jobs do not invent milestones; other activity stays out', () => {
  const narration = { ...job, videoAction: undefined, log: ['正在配音 · 1/4'] };
  expect(videoActivity([narration], works, now)[0].detail).toBe('正在配音 · 1/4');
  expect(videoActivity([{ ...narration, kind: 'revise', workId: 'two', log: [] }], works, now)[0].progress).toBeUndefined();
  expect(videoActivity([{ ...job, kind: 'publish' }, { ...job, kind: 'script' }, { ...job, workId: 'missing' }], works, now)).toEqual([]);
});

test('completion and interruption replace the spinner briefly; cancellation disappears', () => {
  const done = { ...job, status: 'done' as const, finishedAt: new Date(now).toISOString() };
  expect(videoActivity([done], works, now)[0]).toMatchObject({ active: false, title: '视频制作完成' });
  expect(videoActivity([{ ...done, status: 'failed' }], works, now)[0].title).toBe('制作中断');
  expect(videoActivity([{ ...done, status: 'cancelled' }], works, now)).toEqual([]);
  expect(videoActivity([done], works, now + 300000)).toEqual([]);
});
