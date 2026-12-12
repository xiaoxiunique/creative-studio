import { beforeEach, expect, test } from 'bun:test';
import { emit } from '../server/events';
import { saveMaterialText } from '../server/materials';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { startTriggers } from '../server/triggers';
import { createWorkFromTopic, generatePublish, generateTopics, transcribeVoice } from '../server/writing';
import { fakeAgent, freshHome } from './helpers';

beforeEach(freshHome);
const now = '2026-12-12T01:00:00Z';

function projectWithMaterials() {
  const p = createProject({ name: '小红书', type: 'personal-ip' });
  const m1 = saveMaterialText({ kind: 'note', text: '删了 842 行编辑器代码', projectId: p.id, capturedAt: now, clientId: 'a' }).material;
  const m2 = saveMaterialText({ kind: 'note', text: '三个人问能不能直接改', projectId: p.id, capturedAt: now, clientId: 'b' }).material;
  return { p, m1, m2 };
}

test('topics drop unknown materials and cap 3', async () => {
  const { p, m1, m2 } = projectWithMaterials();
  const t = (title: string, ids: string[]) => ({ title, why: '因为', materialIds: ids });
  const agent = fakeAgent({ answer: () => JSON.stringify({ topics: [t('一', [m1.id]), t('二', ['mat_none']), t('三', [m2.id]), t('四', [m1.id, m2.id]), t('五', [m2.id])] }) });
  const topics = await generateTopics(p.id, agent);
  expect(topics.map((x) => x.title)).toEqual(['一', '三', '四']);
  expect(stores.topics.all().length).toBe(3);
  expect(agent.prompts[0]).toContain('删了 842 行编辑器代码');
});

test('work from topic marks used', async () => {
  const { p, m1 } = projectWithMaterials();
  const topic = stores.topics.put({ id: 'top_1', projectId: p.id, title: '为什么不做编辑器', why: '', materialIds: [m1.id], status: 'new', createdAt: now });
  const agent = fakeAgent({ answer: () => '{"title":"为什么不做编辑器","script":"第三个人问我……"}' });
  const work = await createWorkFromTopic(topic.id, agent);
  expect(work.title).toBe('为什么不做编辑器');
  expect(work.script).toBe('第三个人问我……');
  expect(work.projectId).toBe(p.id);
  expect(stores.topics.get('top_1')!.status).toBe('used');
});

test('publish validates lengths', async () => {
  const { p } = projectWithMaterials();
  const by = { agent: 'claude' as const };
  stores.works.put({ id: 'wrk_p', projectId: p.id, topicId: null, title: 't', script: '', takeFile: null, transcript: null,
    currentVersion: 1, comments: [], createdAt: now, versions: [{ n: 1, parent: null, createdAt: now, video: '/tmp/v1.mp4', by, note: '', changedSegmentIds: [],
      edit: { segments: [{ id: 's', src: { start: 0, end: 4 }, caption: '', overlays: [], by }] } }] });
  const agent = fakeAgent({ answer: () => JSON.stringify({ title: '一二三四五六七八九十一二三四五六七八九十多出来的', body: '正文', tags: ['#独立开发', 'AI编程'] }) });
  let coverAt = -1;
  const pub = await generatePublish('wrk_p', { agent, cover: async (_v, at) => { coverAt = at; } });
  expect(stores.works.get('wrk_p')?.preparedVersion).toBe(1);
  expect(pub.title.length).toBe(20);
  expect(pub.tags).toEqual(['独立开发', 'AI编程']);
  expect(coverAt).toBe(2);
});

test('voice material gets transcribed', async () => {
  const p = createProject({ name: 'x', type: 'personal-ip' });
  stores.materials.put({ id: 'mat_v', projectId: p.id, kind: 'voice', file: 'mat_v.m4a', capturedAt: now, createdAt: now });
  await transcribeVoice('mat_v', async () => [{ text: '今天', start: 0, end: 1 }, { text: '想到', start: 1, end: 2 }]);
  expect(stores.materials.get('mat_v')!.text).toBe('今天想到');
});

test('material trigger debounces', async () => {
  const { p } = projectWithMaterials();
  const calls: string[] = [];
  const stop = startTriggers({ debounceMs: 50, generate: async (id) => { calls.push(id); } });
  for (const id of ['m1', 'm2', 'm3']) {
    stores.materials.put({ id, projectId: p.id, kind: 'note', text: id, capturedAt: now, createdAt: now });
    emit({ type: 'material', id });
  }
  await Bun.sleep(120);
  stop();
  expect(calls).toEqual([p.id]);
});

test('turning off automatic topics cancels a pending material trigger', async () => {
  const { p } = projectWithMaterials();
  const calls: string[] = [];
  const stop = startTriggers({ debounceMs: 20, generate: async id => { calls.push(id); } });
  stores.materials.put({ id: 'mx', projectId: p.id, kind: 'note', text: 'x', capturedAt: now, createdAt: now });
  emit({ type: 'material', id: 'mx' });
  stores.projects.update(p.id, old => ({ ...old, settings: { ...old.settings, triggers: [{ kind: 'manual' }] } }));
  await Bun.sleep(60);
  stop();
  expect(calls).toEqual([]);
});

test('no trigger without setting', async () => {
  const p = createProject({ name: 'x', type: 'ad' });
  const calls: string[] = [];
  const stop = startTriggers({ debounceMs: 10, generate: async (id) => { calls.push(id); } });
  stores.materials.put({ id: 'mx', projectId: p.id, kind: 'note', text: 'x', capturedAt: now, createdAt: now });
  emit({ type: 'material', id: 'mx' });
  await Bun.sleep(50);
  stop();
  expect(calls).toEqual([]);
});
