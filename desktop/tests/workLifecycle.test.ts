import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { createProject } from '../server/projects';
import { filmTitle, keepTitle, restartFilmJob, startFilm } from '../server/production/agentFilm';
import { enqueue, recoverJobs, stopJobs, waitForJob } from '../server/production/jobs';
import { stores } from '../server/store';
import { fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0, hostname: '127.0.0.1' }); });
afterEach(() => { server.stop(); setAgentOverride(null); });

const api = (path: string, method = 'GET', data?: object) => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify(data ?? {}),
});

function work(projectId: string, overrides: Record<string, unknown> = {}) {
  return stores.works.put({ id: 'wrk_resume', projectId, title: '雨天窗边', autoTitle: '雨天窗边', script: '雨天窗边，用钢琴声',
    topicId: null, takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [], createdAt: '', ...overrides });
}

function interrupted(projectId: string) {
  return stores.jobs.put({ id: 'job_interrupted', kind: 'produce', videoAction: 'film', workId: 'wrk_resume', projectId,
    request: { message: '雨天窗边，用钢琴声', materialIds: [] }, status: 'interrupted', log: [], createdAt: '' });
}

test('the first sentence of the brief becomes the title', () => {
  expect(filmTitle('帮我做一条雨天窗边的视频。用钢琴声')).toBe('雨天窗边的视频');
  expect(filmTitle('做一条 30 秒的咖啡视频')).toBe('30 秒的咖啡视频');
  expect(filmTitle('这一条讲周末清晨的菜市场，最多两分钟')).toStartWith('这一条讲周末清晨的菜市场');
  expect([...filmTitle('帮我做一条' + '很长'.repeat(20))].length).toBe(16);

  expect(filmTitle('/Users/not/projects/devs/opensource/xiaoxiunique 根据我本地的工作目录，帮我总结')).toStartWith('根据我本地的工作目录');
});

test('title.txt never overwrites a title the user changed', () => {
  expect(keepTitle({ title: '雨天窗边', autoTitle: '雨天窗边' }, '成片标题')).toBe('成片标题');
  expect(keepTitle({ title: '我的雨天', autoTitle: '雨天窗边' }, '成片标题')).toBe('我的雨天');
  expect(keepTitle({ title: '未命名作品' }, '成片标题')).toBe('成片标题');
});

test('a film interrupted by a desktop exit is requeued with its original request', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  work(p.id);
  interrupted(p.id);
  setAgentOverride(fakeAgent({ act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '收到'); } }));
  const restarted = recoverJobs(restartFilmJob);
  expect(restarted.map(j => j.id)).toEqual(['job_interrupted']);
  expect(stores.jobs.get('job_interrupted')!.status).toBe('interrupted');
  const next = stores.jobs.latestFilm('wrk_resume')!;
  expect(next.id).not.toBe('job_interrupted');
  expect(next.request).toEqual({ message: '雨天窗边，用钢琴声', materialIds: [] });
  await waitForJob(next.id);
  expect(stores.jobs.get(next.id)!.status).toBe('done');
});

test('a user cancellation is not restored on restart', () => {
  const p = createProject({ name: 'A', type: 'general' });
  work(p.id);
  stores.jobs.put({ id: 'job_user', kind: 'produce', videoAction: 'film', workId: 'wrk_resume', projectId: p.id,
    request: { message: '不要这条', materialIds: [] }, status: 'cancelled', log: [], createdAt: '' });
  const restarted = recoverJobs(restartFilmJob);
  expect(restarted).toEqual([]);
  expect(stores.jobs.get('job_user')!.status).toBe('cancelled');
  expect(stores.jobs.latestFilm('wrk_resume')!.id).toBe('job_user');
});

test('desktop exit marks a running film as interrupted instead of cancelled', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  work(p.id);
  const started = Promise.withResolvers<void>();
  const job = enqueue('produce', { workId: 'wrk_resume', projectId: p.id, videoAction: 'film',
    request: { message: '雨天窗边', materialIds: [] } }, async (_log, signal) => {
    started.resolve();
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
  });
  await started.promise;
  await stopJobs();
  expect((await waitForJob(job.id)).status).toBe('interrupted');
  await Bun.sleep(0);
});

test('重新制作 retries the last request and materials', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  setAgentOverride(fakeAgent({ act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '收到'); } }));
  const first = startFilm(p.id, '帮我做一条雨天窗边的视频', []);
  await waitForJob(first.id);
  const id = first.workId!;
  expect(stores.works.get(id)!.title).toBe('雨天窗边的视频');
  const response = await api('works/' + id + '/retry', 'POST');
  expect(response.status).toBe(200);
  const retry = await response.json();
  expect(retry.workId).toBe(id);
  expect(retry.request.message).toBe('帮我做一条雨天窗边的视频');
  await waitForJob(retry.id);
});
