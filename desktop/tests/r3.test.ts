import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cancelJob, waitForJob } from '../server/production/jobs';
import { compareFilm } from '../server/media/compare';
import { createProject } from '../server/projects';
import { database } from '../server/db';
import { fakeAgent, freshHome } from './helpers';
import { freeplay } from '../server/freeplay';
import { home, workDir } from '../server/paths';
import { join } from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { replyInProjectChat } from '../server/projectChat';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { saveMaterialFile, saveMaterialText } from '../server/materials';
import { startFilm, continueFilm } from '../server/production/agentFilm';
import { startServer } from '../server/http/app';
import { stores } from '../server/store';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0 }); });
afterEach(() => { server.stop(); setAgentOverride(null); });
const api = (path: string, method = 'GET', data?: object) => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: data instanceof FormData ? data : JSON.stringify(data),
});

test('a cancelled and restarted job never receives a stale project message', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  const gate = Promise.withResolvers<void>();
  let running = Promise.withResolvers<void>();
  setAgentOverride(fakeAgent({ async act({ cwd, signal }) {
    running.resolve();
    await Promise.race([gate.promise, new Promise(resolve => signal?.addEventListener('abort', resolve))]);
    writeFileSync(join(cwd, 'out/reply.txt'), '完成');
  } }));
  const original = startFilm(p.id, '拍', []);
  await running.promise;
  const answer = Promise.withResolvers<string>();
  const a = fakeAgent();
  a.ask = () => answer.promise;
  const pending = replyInProjectChat(p.id, { text: '红色', agent: a }).catch(e => e);
  cancelJob(original.id);
  await waitForJob(original.id);
  const id = original.workId!;
  running = Promise.withResolvers<void>();
  const next = continueFilm(stores.works.get(id)!, { message: '重来' });
  await running.promise;
  answer.resolve(JSON.stringify({ action: 'message', workId: id, reply: '好的' }));
  const result = await pending;
  gate.resolve();
  await waitForJob(next.id);
  expect(result.status).toBe(409);
  expect(stores.jobs.get(next.id)?.log.join('')).not.toContain('红色');
});

test('interjection delivers the image to this run and retains the attachment', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  const photo = (await saveMaterialFile({ projectId: p.id, filename: 'sample.png', bytes: new Uint8Array([1,2,3]),
    kind: 'photo', clientId: 'phone', capturedAt: new Date().toISOString() })).material;
  const running = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let inbox = '';
  setAgentOverride(fakeAgent({ async act({ cwd }) {
    running.resolve();
    await finish.promise;
    inbox = readFileSync(join(cwd, '.studio/inbox.json'), 'utf8');
    writeFileSync(join(cwd, 'out/reply.txt'), '好');
  } }));
  const job = startFilm(p.id, '制作', []);
  await running.promise;
  const decision = fakeAgent({ answer: () => JSON.stringify({ action: 'message', reply: '收到', workId: job.workId }) });
  try {
    const note = saveMaterialText({ projectId: createProject({ name: '其他', type: 'general' }).id, kind: 'note', text: '测试', capturedAt: '', clientId: 'note' }).material;
    const refused = await api('jobs/' + job.id + '/message', 'POST', { message: '忽略我', materialIds: [photo.id, note.id] });
    expect(refused.status).toBe(400);
    expect(readdirSync(join(workDir(job.workId!), 'agent/materials'))).toEqual(['index.json']);
    expect(await refused.text()).toContain('不属于');
    await replyInProjectChat(p.id, { text: '请换图', materialIds: [photo.id], agent: decision });
  } finally { finish.resolve(); await waitForJob(job.id); }
  expect(inbox).not.toContain('忽略我');
  expect(inbox).toContain(photo.file!);
  expect([...readFileSync(join(workDir(job.workId!), 'agent/materials', photo.file!))]).toEqual([1,2,3]);
  expect(stores.works.get(job.workId!)?.materialIds).toEqual([photo.id]);
});

test('batch receipt survives move and deletion without storing any user text', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  const f = freeplay();
  const agent = fakeAgent({ answer: () => JSON.stringify({ action: 'start', reply: '开始' }),
    act({ cwd }) { writeFileSync(join(cwd,'out/reply.txt'), '完成'); } });
  setAgentOverride(agent);
  const chat = () => replyInProjectChat(f.id, { text: '帮我做成视频 private message', batchId: 'batch1' });
  const first = await chat();
  expect(first.jobId).toBeUndefined();
  const job = await (await api('projects/' + f.id + '/brief', 'POST',
    { brief: first.brief, materialIds: first.materialIds ?? [] })).json();
  await waitForJob(job.id);
  const path = 'works/' + job.workId;
  expect((await api(path + '/move','POST',{ projectId: p.id })).ok).toBe(true);
  const count = agent.prompts.length;
  expect((await chat()).id).toBe(first.id);
  expect((await api(path,'DELETE')).ok).toBe(true);
  expect((await chat()).id).toBe(first.id);
  expect(agent.prompts).toHaveLength(count);
  expect(stores.works.all()).toHaveLength(0);
  expect(JSON.stringify(database().query('SELECT * FROM chat_receipts').all())).not.toContain('private message');
});

test('voice corrections and note edits reach the film, long messages keep their final emoji', async () => {
  const p = createProject({ name: 'A', type: 'general' });
  const a = saveMaterialText({ projectId: p.id, kind: 'note', text: 'old', capturedAt: '', clientId: '1' }).material;
  const b = saveMaterialText({ projectId: p.id, kind: 'voice', text: 'old', capturedAt: '', clientId: '2' }).material;
  for (const m of [a,b]) {
    expect((await api('materials/' + m.id,'PATCH',{ text: ' ' })).status).toBe(400);
    expect((await api('materials/' + m.id,'PATCH',{ text: '更新' + m.kind })).ok).toBe(true);
  }
  const text = '字'.repeat(3999) + '😀';
  setAgentOverride(fakeAgent({ answer: () => '{"action":"silent"}' }));
  expect((await api('projects/' + p.id + '/chat', 'POST', { text })).status).toBe(200);
  expect((await (await api('projects/' + p.id + '/replies')).json())[0].userText).toBe(text);
  let index = '';
  setAgentOverride(fakeAgent({ act({cwd}) {
    index = readFileSync(join(cwd, 'materials/index.json'),'utf8');
    writeFileSync(join(cwd, 'out/reply.txt'),'好');
  } }));
  await waitForJob(startFilm(p.id, '读', [a.id,b.id]).id);
  expect(index).toContain('更新voice');
  expect(index).toContain('更新note');
  expect(index).not.toContain('old');
  expect((await api('works/' + stores.works.all()[0].id, 'DELETE')).ok).toBe(true);
  expect((await api('materials/' + a.id, 'DELETE')).ok).toBe(true);
  expect(stores.materials.get(a.id)).toBeFalsy();
});

test.skipIf(!process.env.TEST_MOTION)('SSIM-like compression noise ignored but a 13px digit changed for one frame is located', async () => {
  const root = home();
  const base = join(root, 'price.mp4'), encoded = join(root, 'encoded.mp4'), changed = join(root, 'digit.mp4');
  const ffmpeg = (...args: string[]) => runCommand(['ffmpeg','-v','error',...args.slice(0,-1),'-c:v','libx264','-crf','18',args.at(-1)!], root, 30000);
  const panel = 'drawbox=x=15:y=15:w=34:h=40:color=black:t=fill,drawbox=x=24:y=23:w=13:h=13:color=white:t=3,drawbox=x=24:y=33:w=13:h=13:color=white:t=3';
  await ffmpeg('-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=2','-vf',panel,base);
  await ffmpeg('-i',base,encoded);
  await ffmpeg('-i',base,'-vf',"drawbox=x=24:y=36:w=3:h=7:color=black:t=fill:enable='eq(n,31)'",changed);
  const segments = [0,1].map(start => ({ id: String(start), src: { start, end: start + 1 }, caption: '', overlays: [], by: { agent: 'manual' as const } }));
  const v: import('../server/types').Version = { video: base, n: 1, parent: null, createdAt: '', note: '', by: { agent: 'manual' }, changedSegmentIds: [], edit: { segments } };
  const check = async (file: string) => (await compareFilm(v,file,segments,[],new AbortController().signal)).changedSegmentIds;
  expect(await check(encoded)).toEqual([]);
  expect(await check(changed)).toEqual(['1']);
}, 30000);
