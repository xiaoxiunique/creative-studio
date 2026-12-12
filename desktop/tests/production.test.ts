import { beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onEvent, recoverJobs, waitForJob } from '../server/production/jobs';
import { linesForVoice } from '../server/production/narrate';
import { attachTake, produceFirstVersion } from '../server/production/produce';
import { applyManualEdit, reviseSegments } from '../server/production/revise';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import type { Edit, StudioEvent, Work } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

beforeEach(freshHome);

const words = [
  { text: '今天', start: 0, end: 0.5 }, { text: '聊聊', start: 0.6, end: 1 },
  { text: '预览', start: 2, end: 2.5 }, { text: '工具', start: 2.6, end: 3 },
  { text: '就这样', start: 4, end: 5 }];
const deps = (agent = fakeAgent()) => ({
  agent, transcribe: async () => words, render: async () => {}, probe: async () => 10,
});

function makeWork(): Work {
  const p = createProject({ name: '小红书', type: 'personal-ip' });
  return stores.works.put({
    id: 'wrk_t', projectId: p.id, topicId: null, title: '标题', script: '今天聊聊预览工具', takeFile: '/tmp/take.mp4',
    transcript: null, currentVersion: null, versions: [], comments: [], createdAt: new Date().toISOString(),
  });
}

const editIn = (cwd: string): Edit => JSON.parse(readFileSync(join(cwd, 'edit.json'), 'utf8'));
const writeEdit = (cwd: string, e: Edit) => writeFileSync(join(cwd, 'edit.json'), JSON.stringify(e));

test('first version uses draft then agent edit', async () => {
  makeWork();
  const agent = fakeAgent({ act: ({ cwd }) => { const e = editIn(cwd); e.segments[0].caption = '开场'; writeEdit(cwd, e); } });
  const v = await produceFirstVersion('wrk_t', deps(agent));
  expect(v.n).toBe(1);
  expect(v.edit.segments[0].caption).toBe('开场');
  expect(v.edit.segments.length).toBe(3);
  expect(stores.works.get('wrk_t')!.currentVersion).toBe(1);
});

async function withV1() {
  makeWork();
  await produceFirstVersion('wrk_t', deps());
  return stores.works.get('wrk_t')!.versions[0].edit;
}

test('revise only target segment', async () => {
  const v1 = await withV1();
  const [a, b, c] = v1.segments;
  const agent = fakeAgent({ act: ({ cwd }) => {
    const e = editIn(cwd); e.segments[1] = { ...e.segments[1], id: 'seg_new', caption: '换个说法' }; writeEdit(cwd, e);
  } });
  const v2 = await reviseSegments('wrk_t', { versionN: 1, segmentIds: [b.id], instruction: '这里不像我', agent: { agent: 'codex', model: 'gpt-6.3-astra' } }, deps(agent));
  expect(v2.n).toBe(2);
  expect(v2.parent).toBe(1);
  expect(v2.changedSegmentIds).toEqual(['seg_new']);
  expect(v2.edit.segments[1].by).toEqual({ agent: 'codex', model: 'gpt-6.3-astra' });
  expect(v2.edit.segments[0]).toEqual(a);
  expect(v2.edit.segments[2]).toEqual(c);
  expect(stores.works.get('wrk_t')!.currentVersion).toBe(2);
});

test('revise rejects touching others', async () => {
  const v1 = await withV1();
  const agent = fakeAgent({ act: ({ cwd }) => {
    const e = editIn(cwd); e.segments[0].caption = '偷偷改'; e.segments[1].caption = '改这里'; writeEdit(cwd, e);
  } });
  await expect(reviseSegments('wrk_t', { versionN: 1, segmentIds: [v1.segments[1].id], instruction: 'x' }, deps(agent)))
    .rejects.toThrow('不该改的片段');
  expect(stores.works.get('wrk_t')!.versions.length).toBe(1);
});

test('agent bad json fails job readable', async () => {
  const v1 = await withV1();
  const agent = fakeAgent({ act: ({ cwd }) => writeFileSync(join(cwd, 'edit.json'), '不是json') });
  await expect(reviseSegments('wrk_t', { versionN: 1, segmentIds: [v1.segments[0].id], instruction: 'x' }, deps(agent)))
    .rejects.toThrow('edit.json');
  expect(stores.works.get('wrk_t')!.versions.length).toBe(1);
});

test('manual edit makes new version', async () => {
  const v1 = await withV1();
  const b = v1.segments[1];
  const v2 = await applyManualEdit('wrk_t', { versionN: 1, segments: [{ ...b, caption: '我手改的' }] }, deps());
  expect(v2.by).toEqual({ agent: 'manual' });
  expect(v2.edit.segments[1].caption).toBe('我手改的');
  expect(v2.edit.segments[1].by).toEqual({ agent: 'manual' });
  expect(v2.edit.segments[0]).toEqual(v1.segments[0]);
  expect(v2.changedSegmentIds).toEqual([b.id]);
});

test('same take clientId no duplicate job', async () => {
  makeWork();
  const bytes = new TextEncoder().encode('video');
  const first = await attachTake('wrk_t', bytes, 'take.MOV', 'c1', deps());
  const second = await attachTake('wrk_t', bytes, 'take.MOV', 'c1', deps());
  expect(first.created).toBe(true);
  expect(second.created).toBe(false);
  expect(second.job.id).toBe(first.job.id);
  expect((await waitForJob(first.job.id)).status).toBe('done');
});

test('recoverJobs marks interrupted', () => {
  stores.jobs.put({ id: 'job_x', kind: 'produce', status: 'running', log: [], createdAt: '' });
  recoverJobs();
  expect(stores.jobs.get('job_x')!.status).toBe('failed');
  expect(stores.jobs.get('job_x')!.error).toBe('服务重启，任务中断');
});

test('events emitted', async () => {
  makeWork();
  const seen: StudioEvent[] = [];
  const off = onEvent((e) => seen.push(e));
  await produceFirstVersion('wrk_t', deps());
  off();
  expect(seen).toContainEqual({ type: 'work', id: 'wrk_t' });
});

test('global styling leaves the source intact, survives local edits and rolls back', async () => {
  const { restyle, setCurrent } = await import('../server/production/revise');
  const { styles } = await import('../server/media/style');
  const v1 = await withV1();
  const v2 = await restyle('wrk_t', 1, styles[1], deps());
  expect(v2.parent).toBe(1);
  expect(v2.edit.segments).toEqual(v1.segments);
  expect(v2.changedSegmentIds).toEqual(v1.segments.map(s => s.id));
  expect(v1.style).toBeUndefined();
  const v3 = await applyManualEdit('wrk_t', { versionN: 2, segments: [{ ...v1.segments[0], caption: '改字幕' }] }, deps());
  expect(v3.edit.style).toEqual(styles[1]);
  const v4 = await reviseSegments('wrk_t', { versionN: 3, segmentIds: [v1.segments[0].id], instruction: '快一点' }, deps());
  expect(v4.edit.style).toEqual(styles[1]);
  expect(setCurrent('wrk_t', 1).currentVersion).toBe(1);
  await expect(restyle('wrk_t', 4, styles[2], deps())).rejects.toThrow('版本已变化');
  await expect(restyle('wrk_t', 1, styles[0], { ...deps(), render: async () => { throw new Error('failed'); } })).rejects.toThrow('failed');
  expect(stores.works.get('wrk_t')!.currentVersion).toBe(1);
  expect(stores.works.get('wrk_t')!.versions).toHaveLength(4);
});

test('narration keeps English terms whole and avoids isolated short clauses', () => {
  const script = '这次我改的是 iOS 和 Android 两端的 Bridge。以前，封禁账号在 Bridge 这一层就被拦住了。';
  const lines = linesForVoice(script);
  expect(lines.join('').replaceAll(' ', '')).toBe(script.replaceAll(' ', ''));
  expect(lines.filter(line => line.includes('Bridge'))).toHaveLength(2);
  expect(lines.every(line => line.length >= 5)).toBe(true);
  expect(linesForVoice('最后，测试通过了。')).toEqual(['最后，测试通过了。']);
});
