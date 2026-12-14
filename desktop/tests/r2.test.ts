import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../server/http/app';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { saveMaterialText } from '../server/materials';
import { compareFilm } from '../server/media/compare';
import { home } from '../server/paths';
import { startFilm, continueFilm } from '../server/production/agentFilm';
import { waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { completedReply, fakeAgent, freshHome } from './helpers';

import { freeplay } from '../server/freeplay';
import { generatePublish } from '../server/writing';
import { setCurrent } from '../server/production/produce';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0 }); });
afterEach(() => { server.stop(); setAgentOverride(null); });
const api = (path: string, method = 'GET', data?: object) => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: data instanceof FormData ? data : JSON.stringify(data),
});
function note(projectId: string) {
  return saveMaterialText({ projectId, kind: 'note', text: '海边', capturedAt: new Date().toISOString(), clientId: crypto.randomUUID() }).material;
}

test('organize rejects missing, malformed and unknown project scopes before invoking any agent', async () => {
  const agent = fakeAgent();
  setAgentOverride(agent);
  const p = createProject({ name: '私有', type: 'general' });
  note(p.id);
  for (const input of [{}, { projectId: ' ' }, { projectId: 'other' }, { projectId: p.id, force: 'false' },
    { projectId: p.id, tzOffset: {} }, { projectId: [] }]) {
    expect((await api('materials/organize', 'POST', input)).status).toBe(400);
  }
  const broken = await fetch(server.url + '/api/materials/organize', {
    method: 'POST', headers: { Authorization: 'Bearer ' + server.token }, body: '{',
  });
  expect(broken.status).toBe(400);
  expect(agent.prompts).toHaveLength(0);
});

test('project assistant remembers, starts once per batch, continues with context, no instruction notes', async () => {
  const p = createProject({ name: '散步', type: 'general' });
  const m = note(p.id);
  const other = note(createProject({ name: '隔离', type: 'general' }).id);
  let decision: object = { action: 'reply', reply: '拍潮水' };
  const staged: string[] = [];
  const agent = fakeAgent({ answer: () => JSON.stringify(decision), act({ cwd }) {
    staged.push(readFileSync(join(cwd, 'request.json'), 'utf8') + readFileSync(join(cwd, 'materials/index.json'), 'utf8'));
    writeFileSync(join(cwd, 'out/reply.txt'), '想看日落吗？');
  } });
  setAgentOverride(agent);
  const chat = (text: string, batchId: string, materialIds: string[] = []) =>
    api('projects/' + p.id + '/chat', 'POST', { text, batchId, materialIds }).then(r => r.json()).then(completedReply);
  await chat('有什么建议', '1', [m.id]);
  decision = { action: 'start', brief: '潮汐', materialIds: [m.id], reply: '开始' };
  const [a,b] = await Promise.all([chat('做吧', '2'), chat('做吧', '2')]);
  expect(a.id).toBe(b.id);
  expect(a.brief).toBe('潮汐');
  expect(a.jobId).toBeUndefined();
  expect(stores.works.all()).toHaveLength(0);
  const go = await chat('开始', '2b');
  expect((await waitForJob(go.jobId!)).status).toBe('done');
  expect(staged[0]).toContain('拍潮水');
  expect(staged[0]).toContain(m.id);
  expect(staged[0]).toContain('做吧');
  expect(stores.works.all()).toHaveLength(1);
  expect(stores.works.conversation(go.workId!)[0].steps).toBeUndefined();
  expect(stores.jobs.get(go.jobId!)?.log.join('')).not.toContain('正在制作视频');
  decision = { action: 'continue', workId: go.workId, reply: '继续' };
  const next = await chat('可以', '3');
  await waitForJob(next.jobId!);
  expect(next.workId).toBe(go.workId);
  expect(agent.prompts.at(-2)).toContain('想看日落吗');
  expect(agent.prompts.join('')).not.toContain(other.id);
  expect(stores.materials.forProject(p.id)).toHaveLength(1);
  decision = { action: 'organize', reply: '已整理' };
  await chat('整理', '4');
  expect(agent.prompts.at(-1)).toContain(m.id);
});

test('freeplay transfer preserves shared sources; deleting works and projects releases references', async () => {
  const p = createProject({ name: '我的项目', type: 'general' });
  const f = freeplay();
  const m = note(f.id);
  setAgentOverride(fakeAgent({ act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '好'); } }));
  const [a,b] = [startFilm(f.id, 'A', [m.id]), startFilm(f.id, 'B', [m.id])];
  await Promise.all([waitForJob(a.id), waitForJob(b.id)]);
  const path = 'works/' + a.workId;
  expect((await api(path + '/move', 'POST', { projectId: 'missing' })).status).toBe(400);
  expect((await api(path + '/move', 'POST', { projectId: p.id })).status).toBe(200);
  expect(stores.works.get(a.workId!)?.projectId).toBe(p.id);
  const copied = stores.materials.forProject(p.id)[0];
  expect(copied.id).not.toBe(m.id);
  expect(stores.works.conversation(a.workId!)[0].materialIds).toEqual([copied.id]);
  expect((await api('materials/' + copied.id, 'DELETE')).status).toBe(409);
  expect((await api('works/' + b.workId, 'DELETE')).ok).toBe(true);
  expect((await api('materials/' + m.id, 'DELETE')).ok).toBe(true);
  expect((await api('projects/' + p.id, 'DELETE')).ok).toBe(true);
  expect(stores.works.all()).toHaveLength(0);
  expect(stores.works.conversation(a.workId!)).toEqual([]);
  expect(stores.materials.get(copied.id)?.projectId).toBe(f.id);
  expect((await api('materials/' + copied.id, 'DELETE')).ok).toBe(true);
});

test.skipIf(!process.env.TEST_MOTION)('compare catches frame two; discussion attachments follow their branch and copy follows the delivered movie', async () => {
  const p = createProject({ name: '分支', type: 'general' });
  const a = note(p.id), b = note(p.id);
  let discuss = false;
  const make = (file: string, change: boolean) => runCommand(['ffmpeg', '-v','error','-f','lavfi','-i','color=black:s=320x180:r=30:d=2',
    ...(change ? ['-vf', "drawbox=color=red:t=fill:enable='eq(n,1)+gte(n,30)'"] : []),
    '-c:v','libx264','-g','1',file], home(), 10000);
  const inputs: string[][] = [];
  setAgentOverride(fakeAgent({ async act({ cwd }) {
    inputs.push(JSON.parse(readFileSync(join(cwd, 'materials/index.json'), 'utf8')).map((m: { id: string }) => m.id));
    if (discuss) return void writeFileSync(join(cwd,'out/reply.txt'), '已了解');
    await make(join(cwd, 'out/video.mp4'), false);
    writeFileSync(join(cwd,'out/shots.json'),JSON.stringify([0,1].map(start => ({ start, end: start + 1, description: '黑' }))));
    writeFileSync(join(cwd,'out/publish.json'),JSON.stringify({ title: '最终', body: '正文', tags: ['夜色'] }));
  } }));
  const initial = note(p.id);
  const first = await waitForJob(startFilm(p.id, '第一句话', [initial.id]).id);
  const id = first.workId!;
  const v = stores.works.version(id, 1)!;
  const red = join(home(), 'flash.mp4');
  await make(red, true);
  expect((await compareFilm(v, red, v.edit.segments, [], new AbortController().signal)).changedSegmentIds).toEqual(['shot-1','shot-2']);
  const send = async (versionN: number, materialIds: string[]) => {
    discuss = materialIds.length > 0;
    const j = continueFilm(stores.works.get(id)!, { versionN, message: '下一步', materialIds });
    expect((await waitForJob(j.id)).status).toBe('done');
  };
  await send(1, [a.id]);
  expect((await api('materials/' + a.id, 'DELETE')).status).toBe(409);
  await send(1, []);
  expect(inputs.at(-1)).toEqual([initial.id, a.id]);
  await send(2, [b.id]);
  setCurrent(id, 1);
  await send(1, []);
  expect(inputs.at(-1)).toEqual([initial.id, a.id]);
  const pkg = await generatePublish(id, { agent: fakeAgent({ answer() { throw Error('unexpected rewrite'); } }) });
  expect(pkg).toMatchObject({ title: '最终', body: '正文', tags: ['夜色'] });
}, 30000);
