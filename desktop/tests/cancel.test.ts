import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { workDir } from '../server/paths';
import { enqueue, waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>;
beforeEach(() => {
  freshHome();
  server = startServer({ port: 0, hostname: '127.0.0.1' });
});
afterEach(() => { server.stop(); setAgentOverride(null); });

const post = (path: string, data = {}) => fetch(server.url + '/api/' + path, {
  method: 'POST', headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify(data),
});
const cancel = (id: string) => post('jobs/' + id + '/cancel');

test('cancelling a queued video removes it without waiting for a worker or touching another job', async () => {
  const gate = Promise.withResolvers<void>();
  const block = () => enqueue('topics', {}, () => gate.promise);
  const workers = [block(), block()];
  let started = false;
  const queued = enqueue('produce', { workId: 'wrk_test', videoAction: 'film' }, async () => { started = true; });
  try {
    expect((await cancel(workers[0].id)).status).toBe(409);
    expect((await cancel(queued.id)).status).toBe(200);
    expect((await waitForJob(queued.id)).status).toBe('cancelled');
  } finally {
    gate.resolve();
    await Promise.all(workers.map(w => waitForJob(w.id)));
  }
  expect(started).toBe(false);
  expect((await cancel(workers[0].id)).status).toBe(409);
});

test.skipIf(!process.env.TEST_MOTION)('cancel a real running command; keep its workspace and preserve v1', async () => {
  const p = createProject({ name: '测试', type: 'personal-ip' });
  const id = 'wrk_cancel';
  const dir = workDir(id);
  const video = join(dir, 'v1.mp4');
  writeFileSync(video, 'original');
  const now = new Date().toISOString();
  const work = stores.works.put({ id, projectId: p.id, title: '测试', script: '测试脚本', topicId: null,
    takeFile: null, currentVersion: 1, createdAt: now, transcript: null,
    versions: [{ n: 1, parent: null, createdAt: now, edit: { segments: [] }, video, by: { agent: 'manual' }, note: '', changedSegmentIds: [] }],
    comments: [{ id: 'note', versionN: 1, atSec: 0, text: '保留批注', createdAt: now }] });
  const started = Promise.withResolvers<void>();
  let stage = '';
  setAgentOverride(fakeAgent({ async act({ cwd, signal }) {
    stage = cwd;
    writeFileSync(join(cwd, 'out/video.mp4'), 'partial');
    await runCommand(['/bin/sh', '-c', 'sleep 20 & echo ready; wait'], cwd, 25000, () => started.resolve(), signal);
  } }));
  const response = await post('works/' + id + '/chat', { versionN: 1, message: '换画面' });
  expect(response.status).toBe(200);
  const job = await response.json();
  await started.promise;
  expect(existsSync(stage)).toBe(true);
  expect((await cancel(job.id)).status).toBe(200);
  expect((await waitForJob(job.id)).status).toBe('cancelled');
  expect(stores.works.get(id)).toEqual(work);
  expect(readdirSync(dir).sort()).toEqual(['agent', 'v1.mp4']);
  expect(readdirSync(join(stage, 'out'))).toEqual([]);
  expect(await Bun.file(video).text()).toBe('original');
  expect((await cancel(job.id)).status).toBe(200);
}, 8000);

test('shutdown waits until the detached worker and its subprocess are both gone', async () => {
  const { stopJobs } = await import('../server/production/jobs');
  const ready = Promise.withResolvers<number>();
  const job = enqueue('produce', { videoAction: 'film' }, async (_, signal) => {
    await runCommand(['sh', '-c', 'sleep 60 & echo $!; wait'], '/tmp', 70000, l => ready.resolve(Number(l)), signal);
  });
  const pid = await ready.promise;
  await stopJobs();
  expect((await waitForJob(job.id)).status).toBe('cancelled');
  expect(() => process.kill(pid, 0)).toThrow();
});
