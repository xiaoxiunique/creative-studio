import { enqueue, waitForJob } from '../server/production/jobs';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { materialDir, workDir } from '../server/paths';
import { loadWork } from '../server/production/produce';
import { createProject } from '../server/projects';
import { resetStoresForTest, stores } from '../server/store';
import type { AssetGroup, StudioEvent } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

let srv: ReturnType<typeof startServer>;
const auth = () => ({ Authorization: `Bearer ${srv.token}` });
const api = (path: string, init: RequestInit = {}) =>
  fetch(srv.url + path, { ...init, headers: { ...auth(), ...(init.headers ?? {}) } });

beforeEach(() => {
  freshHome();
  srv = startServer({ port: 0, hostname: '127.0.0.1' });
});
afterEach(() => { srv.stop(); setAgentOverride(null); });

test('health without token', async () => {
  const r = await fetch(srv.url + '/api/health');
  expect(r.status).toBe(200);
  expect((await r.json()).name).toBe('shizhen');
});

test('production view recovers the latest planning step even before a work exists', async () => {
  const ref = { projectId: 'prj_one' };
  await waitForJob(enqueue('topics', ref, async () => {}).id);
  const script = enqueue('script', ref, async () => { throw new Error('口播稿为空'); });
  await waitForJob(script.id);
  const jobs = await (await api('/api/jobs')).json();
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ ...ref, id: script.id, status: 'failed', error: '口播稿为空' });
});

test('401 without token', async () => {
  const r = await fetch(srv.url + '/api/projects');
  expect(r.status).toBe(401);
  expect((await r.json()).error).toContain('口令');
});

test('upload idempotent over http', async () => {
  const form = () => {
    const f = new FormData();
    f.set('file', new File([new Uint8Array([1, 2, 3])], 'a.png'));
    f.set('kind', 'screenshot'); f.set('capturedAt', '2026-12-12T01:00:00Z'); f.set('clientId', 'up1');
    return f;
  };
  const a = await (await api('/api/materials', { method: 'POST', body: form() })).json();
  const b = await (await api('/api/materials', { method: 'POST', body: form() })).json();
  expect(b.id).toBe(a.id);
  expect((await (await api('/api/materials')).json()).length).toBe(1);
});

function seedWork() {
  const p = createProject({ name: 'p', type: 'personal-ip' });
  const by = { agent: 'claude' as const };
  const video = join(workDir('wrk_h'), 'v1.mp4');
  writeFileSync(video, new Uint8Array(1000));
  stores.works.put({ id: 'wrk_h', projectId: p.id, topicId: null, title: 't', script: '', takeFile: '/tmp/take.mp4', transcript: [],
    currentVersion: 1, comments: [], createdAt: '', versions: [{ n: 1, parent: null, createdAt: '', video, by, note: '', changedSegmentIds: [],
      edit: { segments: [{ id: 'sa', src: { start: 0, end: 2 }, caption: 'a', overlays: [], by }, { id: 'sb', src: { start: 2, end: 4 }, caption: 'b', overlays: [], by }] } }] });
}

test('assets retain per-version shots, missing sources, and separate editorial references', async () => {
  seedWork();
  const w = stores.works.get('wrk_h')!;
  const projectId = w.projectId;
  const m = { id: 'mat_a', projectId, kind: 'photo' as const, file: 'a.png', capturedAt: '', createdAt: '' };
  stores.materials.put(m);
  stores.materials.put({ ...m, id: 'other', projectId: 'elsewhere', text: 'unrelated' });
  stores.topics.put({ id: 'idea', projectId, title: '主题', why: '选题原因', materialIds: ['mat_a', 'other'], createdAt: '', status: 'used' });
  stores.works.update(w.id, old => ({ ...old, topicId: 'idea', script: '原始口播' }));
  const [a, b] = w.versions[0].edit.segments;
  stores.works.appendVersion(w.id, { ...w.versions[0], n: 2, parent: 1, video: null,
    motion: { source: '/private/source', draft: true, voice: 'mac', direction: '', images: ['mat_a', 'missing'],
      visuals: ['开头', '正文'], report: [], passed: true },
    edit: { segments: [
      { ...a, original: { materialId: m.id, kind: 'image', start: 0, end: 2 } },
      { ...b, overlays: [{ materialId: m.id, layout: 'pip', from: .345, to: 1 }] },
    ] } });
  const path = '/api/works/wrk_h/versions/';
  expect((await fetch(srv.url + path + '2/assets')).status).toBe(401);
  expect((await api(path + '3/assets')).status).toBe(404);
  const read = async (n: number) => {
    const groups: AssetGroup[] = await (await api(path + n + '/assets')).json();
    return groups.flatMap(g => g.items);
  };
  const before = await read(1);
  expect(before.find(i => i.materialId === m.id)).toMatchObject({ text: '选题参考', missing: true, cues: [] });
  writeFileSync(join(materialDir(), m.file), 'image');
  const after = await read(2);
  expect(JSON.stringify(after)).not.toMatch(/unrelated|private\/source|\/tmp\//);
  const file = after.find(i => i.materialId === m.id)!;
  expect(file).toMatchObject({ text: '选题参考\n视觉参考', missing: false,
    cues: [{ label: '片头', atSec: 0 }, { label: '画中画', atSec: 2.345 }] });
  expect(await (await api(file.url!)).text()).toBe('image');
  expect(after.find(i => i.title === '小样')?.missing).toBe(true);
  expect(after.find(i => i.text === '视觉参考')?.missing).toBe(true);
  expect(after[0].cues?.[1]).toMatchObject({ label: 'b', atSec: 2, previewSec: 2.15, detail: '正文' });
  expect(stores.works.get(w.id)?.currentVersion).toBe(2);
});

test('original take streams ranges only for the matching file and version', async () => {
  seedWork();
  const path = '/api/works/wrk_h/versions/1/take';
  const takeFile = join(workDir('wrk_h'), 'narration.mp4');
  writeFileSync(takeFile, '012345');
  stores.works.update('wrk_h', w => ({ ...w, takeFile }));
  const part = await api(path, { headers: { Range: 'bytes=1-3' } });
  expect(part.status).toBe(206);
  expect(await part.text()).toBe('123');
  unlinkSync(takeFile);
  expect((await api(path)).status).toBe(404);
  const foreign = join(workDir('wrk_other'), 'narration.mp4');
  writeFileSync(foreign, 'other');
  symlinkSync(foreign, takeFile);
  expect((await api(path)).status).toBe(404);
  stores.works.update('wrk_h', w => ({ ...w, takeFile: foreign }));
  expect((await api(path)).status).toBe(404);
});

test('video range', async () => {
  seedWork();
  const r = await api('/api/works/wrk_h/versions/1/video', { headers: { Range: 'bytes=0-99' } });
  expect(r.status).toBe(206);
  expect(r.headers.get('content-range')).toBe('bytes 0-99/1000');
  expect((await r.arrayBuffer()).byteLength).toBe(100);
});

test('video with query token', async () => {
  seedWork();
  const r = await fetch(`${srv.url}/api/works/wrk_h/versions/1/video?token=${srv.token}`);
  expect(r.status).toBe(200);
});

test('a chat request returns a job and pushes its status to connected editors', async () => {
  seedWork();
  setAgentOverride(fakeAgent());
  const events: StudioEvent[] = [];
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}/ws?token=${srv.token}`);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => events.push(JSON.parse(String(m.data)));
  const job = await (await chat({ message: '换画面' })).json();
  expect(job.kind).toBe('produce');
  expect((await waitForJob(job.id)).error).toContain('video.mp4');
  for (let i = 0; i < 50 && !events.length; i++) await Bun.sleep(20);
  ws.close();
  expect(events.some((e) => e.type === 'job' && e.id === job.id)).toBe(true);
  expect(stores.works.get('wrk_h')!.versions.length).toBe(1);
});

test('unknown work 404', async () => {
  const r = await api('/api/works/wrk_none');
  expect(r.status).toBe(404);
  expect((await r.json()).error).toContain('未找到');
});

test('pairing only advertises the active Tailscale listener', async () => {
  expect((await api('/api/pairing')).status).toBe(503);
  srv.stop();
  let address = '192.168.1.10';
  srv = startServer({ port: 0, phoneAddress: () => address });
  expect((await api('/api/pairing')).status).toBe(503);
  address = '100.64.0.10';
  const r = await api('/api/pairing');
  expect(r.status).toBe(200);
  const p = await r.json();
  expect(p.token).toBe(srv.token);
  const base = `http://${address}:${new URL(srv.url).port}`;
  expect(p.urls).toEqual([base]);
  expect(new URL(p.link).searchParams.get('url')).toBe(base);
});

test('a project preview is editable and only saved on confirmation', async () => {
  setAgentOverride(fakeAgent({ answer: () => JSON.stringify({ name: '开发日常', type: 'personal-ip' }) }));
  const post = (path: string, data: unknown) => api('/api/projects/' + path, { method: 'POST', body: JSON.stringify(data) });
  const draft = await (await post('draft', { sentence: '分享产品开发', agent: 'codex' })).json();
  expect(draft.name).toBe('开发日常');
  expect(draft.settings.production.agent).toBe('codex');
  expect(stores.projects.all()).toHaveLength(0);
  const saved = await (await post('confirm', { ...draft, name: '造物日记' })).json();
  expect(stores.projects.all()).toEqual([saved]);
  expect(saved.name).toBe('造物日记');
});

test('manual onboarding does not need an agent', async () => {
  const res = await api('/api/projects/draft', { method: 'POST', body: JSON.stringify({ sentence: '我的广告片', type: 'ad' }) });
  expect((await res.json()).settings.destination).toBe('export');
  expect(stores.projects.all()).toHaveLength(0);
});

test('a second editor cannot overwrite an in-flight render; reloading can recover its status', async () => {
  seedWork();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  setAgentOverride(fakeAgent({ act: () => pending }));
  const revise = () => api('/api/works/wrk_h/chat', { method: 'POST', body: JSON.stringify({ versionN: 1, message: '重做' }) });
  const job = await (await revise()).json();
  try {
    expect((await revise()).status).toBe(409);
    expect((await (await api('/api/jobs')).json()).map((j: { id: string }) => j.id)).toContain(job.id);
  } finally {
    release();
    await waitForJob(job.id);
  }
});

test('the selected model handles the draft and becomes the initial production choice', async () => {
  const calls: (string | undefined)[] = [];
  setAgentOverride({ ...fakeAgent(), async ask(_, options) {
    calls.push(options?.model);
    return JSON.stringify({ name: '独立开发', type: 'personal-ip' });
  } });
  const choice = { agent: 'codex', model: 'chosen-model' };
  const post = (data: object) => api('/api/projects/draft', {
    method: 'POST', body: JSON.stringify({ sentence: '分享产品开发', ...data }),
  });
  const draft = await (await post(choice)).json();
  expect(calls).toEqual(['chosen-model']);
  expect(draft.settings.production).toEqual(choice);
  await post({ agent: 'claude' });
  await post({ type: 'ad', ...choice });
  expect(calls).toEqual(['chosen-model', undefined]);
  expect((await post({ model: 123 })).status).toBe(400);
});

test('publish package follows project and version; old package never supplies another cover', async () => {
  seedWork();
  const work = stores.works.get('wrk_h')!;
  const setDestination = (destination: 'douyin' | 'channels') =>
    stores.projects.update(work.projectId, p => ({ ...p, settings: { ...p.settings, destination } }));
  setDestination('douyin');
  const agent = fakeAgent({ answer: () => JSON.stringify({ title: '标题', body: '正文', tags: [] }) });
  const { generatePublish } = await import('../server/writing');
  await generatePublish(work.id, { agent, cover: async (_, __, path) => { writeFileSync(path, 'one'); } });
  const path = '/api/works/' + work.id;
  const pkg = await (await api(path + '/publish')).json();
  expect(agent.prompts[0]).toContain('抖音');
  const assets = async (n: number) => (await api(path + '/versions/' + n + '/assets')).text();
  expect(await assets(1)).toContain('发布文案');
  expect(pkg.destination).toBe('douyin');
  expect(pkg.coverUrl).toBe(path + '/versions/1/cover');
  expect(await (await api(pkg.coverUrl)).text()).toBe('one');
  setDestination('channels');
  expect((await api(path + '/publish')).status).toBe(409);
  expect((await (await api(path)).json()).preparedVersion).toBeUndefined();
  setDestination('douyin');
  stores.works.appendVersion(work.id, { ...work.versions[0], n: 2, parent: 1 });
  expect((await api(path + '/publish')).status).toBe(409);
  expect(await assets(1)).not.toContain('发布文案');
  expect(await assets(2)).not.toContain('封面');
  expect((await api(path + '/publish', { method: 'POST', body: '{"versionN":1}' })).status).toBe(409);
  expect((await api(path + '/cover?v=2')).status).toBe(404);
  expect(await (await api(pkg.coverUrl)).text()).toBe('one');
});

test('invalid comment timestamps do not poison the phone work list', async () => {
  seedWork();
  for (const atSec of [null, 'no', -1, 5]) {
    const body = JSON.stringify({ versionN: 1, atSec, text: '批注' });
    expect((await api('/api/works/wrk_h/comments', { method: 'POST', body })).status).toBe(400);
  }
  expect(stores.works.get('wrk_h')!.comments).toHaveLength(0);
});

test('the same topic cannot create a second work after phone confirmation', async () => {
  const p = createProject({ name: '选题', type: 'media' });
  stores.topics.put({ id: 'topic', projectId: p.id, title: '一次', why: '', createdAt: '', materialIds: [], status: 'new' });
  setAgentOverride(fakeAgent({ answer: () => '{"script":"第一稿"}' }));
  const confirm = () => api('/api/topics/topic/work', { method: 'POST' });
  const job = await (await confirm()).json();
  expect((await waitForJob(job.id)).error).toContain('video.mp4');
  const second = await confirm();
  if (second.ok) await waitForJob((await second.json()).id);
  expect(second.status).toBe(409);
  expect(stores.works.forProject(p.id)).toHaveLength(1);
});

test('video suffix ranges larger than the movie serve the full movie', async () => {
  seedWork();
  const r = await api('/api/works/wrk_h/versions/1/video', { headers: { Range: 'bytes=-2000' } });
  expect(r.status).toBe(206);
  expect(r.headers.get('content-range')).toBe('bytes 0-999/1000');
});

test('freeplay works without setup, stays outside projects and keeps an isolated production context', async () => {
  const spaces = async () => (await api('/api/spaces')).json();
  const [loose] = await spaces();
  expect(loose.inspiration.subjects.length).toBeGreaterThan(1);
  expect(loose.inspiration.angles.length).toBeGreaterThan(1);
  expect((await api('/api/projects')).status).toBe(200);
  expect(stores.projects.all()).toEqual([]);
  expect(stores.jobs.all()).toEqual([]);
  const post = (path: string, data: object) => api(path, { method: 'POST', body: JSON.stringify(data) });
  const agent = fakeAgent({ answer: () => '{"title":"寻伞","script":"那把伞不见了。"}' });
  setAgentOverride(agent);
  const brief = loose.inspiration.subjects[0];
  const job = await (await post('/api/projects/' + loose.id + '/brief', { brief })).json();
  const done = await waitForJob(job.id);
  expect(done.error).toContain('video.mp4');
  expect(stores.projects.all()).toEqual([]);
  const normal = createProject({ name: '开发日记', type: 'personal-ip' });
  stores.materials.put({ id: 'other', projectId: normal.id, kind: 'note', text: '私人日记', createdAt: '', capturedAt: '' });
  expect((await spaces()).at(-1).id).toBe(loose.id);
  expect(await (await api('/api/projects')).json()).toEqual([normal]);
  expect(stores.works.forProject(normal.id)).toEqual([]);
  const { work, project } = loadWork(job.workId!);
  expect(work.projectId).toBe(loose.id);
  expect(project.settings.destination).toBe('export');
  expect(project.settings.triggers).toEqual([{ kind: 'manual' }]);
  expect(agent.prompts[0]).toContain(brief);
  const topics = await (await post('/api/projects/' + loose.id + '/topics', {})).json();
  expect((await waitForJob(topics.id)).error).toContain('还没有素材');
  expect(agent.prompts).toHaveLength(1);
  expect((await post('/api/projects/free_foreign/brief', { brief })).status).toBe(404);
  expect((await api('/api/projects/' + loose.id, { method: 'PATCH', body: '{}' })).status).toBe(404);
});

function chat(data: object) {
  return api('/api/works/wrk_h/chat', { method: 'POST', body: JSON.stringify({ versionN: 1, message: '开头有点慢？', ...data }) });
}

const thread = async () => (await api('/api/works/wrk_h/conversation')).json();
const postWork = (action: string, data: object) => api('/api/works/wrk_h/' + action, { method: 'POST', body: JSON.stringify(data) });

test('old reviews import once and survive restart', async () => {
  seedWork();
  const legacy = { source: '1', turns: [null, { message: '以前', reply: '收到', at: 1, mentions: [{ name: '左上', at: 1 }] }] };
  for (let i = 0; i < 2; i++) expect((await postWork('conversation/import', legacy)).status).toBe(200);
  resetStoresForTest();
  const { turns } = await thread();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ versionN: 1, message: '以前', mentions: [{ name: '左上', at: 1 }] });
});

test('review mentions reject unrelated materials, absent shots and out-of-bounds frames', async () => {
  seedWork();
  const w = stores.works.get('wrk_h')!;
  stores.materials.put({ id: 'mat_unlisted', projectId: w.projectId, kind: 'note', text: '另一条视频的笔记', capturedAt: '', createdAt: '' });
  const agent = fakeAgent();
  setAgentOverride(agent);
  for (const id of ['material:mat_unlisted', 'shot:other', 'cover', 'frame:4000', 'frame:-100', 'range:10:10', 'range:10:121', 'region:0:500:0:501:100', 'file:/tmp/foo'])
    expect((await chat({ mentions: [id] })).status).toBe(400);
  expect((await chat({ mentions: Array(7).fill('shot:sa') })).status).toBe(400);
  expect(agent.prompts).toHaveLength(0);
});
