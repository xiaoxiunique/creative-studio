import { afterEach, beforeEach, expect, test } from 'bun:test';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { getMaterialGroups, organizeMaterialGroups } from '../server/materialGroups';
import { saveMaterialFile, saveMaterialText } from '../server/materials';
import { cachedScan, fingerprint, saveScan, scanMaterial } from '../server/media/footage';
import { createProject } from '../server/projects';
import { completedReply, fakeAgent, freshHome } from './helpers';

beforeEach(freshHome);
afterEach(() => { setAgentOverride(null); });

test('groups materials by local day and infers categories from Vision scans and kind', async () => {
  const p = createProject({ name: '日常', type: 'general' });
  const portrait = (await saveMaterialFile({
    filename: 'a.jpg', kind: 'photo', bytes: new Uint8Array([1, 2]),
    projectId: p.id, capturedAt: '2026-12-12T17:30:00Z', clientId: 'c1', // +08:00 -> 2026-12-13
  })).material;
  const mountain = (await saveMaterialFile({
    filename: 'b.jpg', kind: 'photo', bytes: new Uint8Array([3, 4]),
    projectId: p.id, capturedAt: '2026-12-13T02:00:00Z', clientId: 'c2', // +08:00 -> 2026-12-13
  })).material;
  const shot = (await saveMaterialFile({
    filename: 'c.png', kind: 'screenshot', bytes: new Uint8Array([5, 6]),
    projectId: p.id, capturedAt: '2026-12-12T08:00:00Z', clientId: 'c3', // +08:00 -> 2026-12-12
  })).material;
  const voice = saveMaterialText({
    kind: 'voice', text: '刚才路过一家旧书店',
    projectId: p.id, capturedAt: '2026-12-12T09:00:00Z', clientId: 'c4',
  }).material;

  saveScan(portrait.id, fingerprint(portrait), { frames: [{ time: 0, text: '', labels: ['portrait', 'person'] }] });
  saveScan(mountain.id, fingerprint(mountain), { frames: [{ time: 0, text: '', labels: ['mountain', 'sky'] }] });

  const res = getMaterialGroups({ projectId: p.id, tzOffset: 480 });
  expect(res.needsOrganize).toBe(true);
  expect(res.days.map((d) => d.date)).toEqual(['2026-12-13', '2026-12-12']);
  expect(res.days[0].categories).toEqual([
    { name: '风景', source: 'rule', materialIds: [mountain.id] },
    { name: '人物', source: 'rule', materialIds: [portrait.id] },
  ]);
  expect(res.days[1].categories).toEqual([
    { name: '语音', source: 'rule', materialIds: [voice.id] },
    { name: '截图', source: 'rule', materialIds: [shot.id] },
  ]);
});

test('AI organization uses Vision and transcript, caches result, and preserves AI names when new material arrives', async () => {
  const p = createProject({ name: '探店', type: 'personal-ip' });
  const coffee = (await saveMaterialFile({
    filename: 'coffee.jpg', kind: 'photo', bytes: new Uint8Array([9, 9]),
    projectId: p.id, capturedAt: '2026-12-13T03:00:00Z', clientId: 'm1',
  })).material;
  const voice = saveMaterialText({
    kind: 'voice', text: '手冲耶加雪菲花香很明显',
    projectId: p.id, capturedAt: '2026-12-13T03:05:00Z', clientId: 'm2',
  }).material;
  const extra = saveMaterialText({
    kind: 'note', text: '记得拍门头',
    projectId: p.id, capturedAt: '2026-12-13T03:10:00Z', clientId: 'm3',
  }).material;

  saveScan(coffee.id, fingerprint(coffee), { frames: [{ time: 0, text: '手冲菜单', labels: ['coffee', 'cup'] }] });

  const agent = fakeAgent({
    answer: () => JSON.stringify({
      days: [{
        date: '2026-12-13',
        categories: [
          { name: '咖啡探店', materialIds: [coffee.id, voice.id, 'mat_nonexistent'] },
        ],
      }],
    }),
  });

  const organized = await organizeMaterialGroups({ projectId: p.id, tzOffset: 480, agent });
  expect(agent.prompts).toHaveLength(1);
  expect(agent.prompts[0]).toContain('vision=[coffee, cup]');
  expect(agent.prompts[0]).toContain('手冲菜单');
  expect(agent.prompts[0]).toContain('手冲耶加雪菲花香很明显');
  expect(organized.needsOrganize).toBe(false);
  expect(organized.days).toEqual([{
    date: '2026-12-13',
    categories: [
      { name: '咖啡探店', source: 'ai', materialIds: [coffee.id, voice.id] },
      { name: '随记', source: 'rule', materialIds: [extra.id] },
    ],
  }]);

  // Cache hit: no second AI call.
  const cached = getMaterialGroups({ projectId: p.id, tzOffset: 480 });
  expect(cached).toEqual(organized);
  await organizeMaterialGroups({ projectId: p.id, tzOffset: 480, agent });
  expect(agent.prompts).toHaveLength(1);

  // Adding a new material keeps previous AI categories and marks needsOrganize.
  const newer = (await saveMaterialFile({
    filename: 'ui.png', kind: 'screenshot', bytes: new Uint8Array([7]),
    projectId: p.id, capturedAt: '2026-12-13T04:00:00Z', clientId: 'm4',
  })).material;
  const incremental = getMaterialGroups({ projectId: p.id, tzOffset: 480 });
  expect(incremental.needsOrganize).toBe(true);
  expect(incremental.days[0].categories.find((c) => c.name === '咖啡探店')).toEqual({
    name: '咖啡探店', source: 'ai', materialIds: [voice.id, coffee.id],
  });
  expect(incremental.days[0].categories.find((c) => c.name === '截图')).toEqual({
    name: '截图', source: 'rule', materialIds: [newer.id],
  });
});

test('HTTP endpoints expose grouped materials and trigger AI organization', async () => {
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  try {
    const p = createProject({ name: 'P', type: 'general' });
    const m = saveMaterialText({
      kind: 'voice', text: '明天早上拍日出',
      projectId: p.id, capturedAt: '2026-12-13T01:00:00Z', clientId: 'v1',
    }).material;

    expect((await fetch(`${srv.url}/api/materials/groups`)).status).toBe(401);

    const headers = { Authorization: `Bearer ${srv.token}` };
    const r1 = await fetch(`${srv.url}/api/materials/groups?projectId=${p.id}&tzOffset=480`, { headers });
    expect(r1.status).toBe(200);
    const initial = await r1.json();
    expect(initial.needsOrganize).toBe(true);
    expect(initial.days[0].categories[0].name).toBe('语音');

    setAgentOverride(fakeAgent({
      answer: () => JSON.stringify({
        days: [{ date: '2026-12-13', categories: [{ name: '日出计划', materialIds: [m.id] }] }],
      }),
    }));
    const r2 = await fetch(`${srv.url}/api/materials/organize`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: p.id, tzOffset: 480 }),
    });
    expect(r2.status).toBe(200);
    const organized = await r2.json();
    expect(organized.needsOrganize).toBe(false);
    expect(organized.days).toEqual([
      { date: '2026-12-13', categories: [{ name: '日出计划', source: 'ai', materialIds: [m.id] }] },
    ]);

    const r3 = await fetch(`${srv.url}/api/materials/groups?projectId=${p.id}&tzOffset=480`, { headers });
    expect(await r3.json()).toEqual(organized);
  } finally {
    srv.stop();
  }
});

test('scanMaterial runs scanner once and caches result by fingerprint', async () => {
  const { material } = await saveMaterialFile({
    filename: 'cat.jpg', kind: 'photo', bytes: new Uint8Array([42, 43]),
    projectId: 'p', capturedAt: '2026-12-13T01:00:00Z', clientId: 'cat',
  });
  let calls = 0;
  const scanner = async () => {
    calls += 1;
    return { frames: [{ time: 0, text: '', labels: ['cat', 'pet'] }] };
  };
  const first = await scanMaterial(material.id, scanner);
  const second = await scanMaterial(material.id, scanner);
  expect(calls).toBe(1);
  expect(first).toEqual({ frames: [{ time: 0, text: '', labels: ['cat', 'pet'] }] });
  expect(second).toEqual(first);
  expect(cachedScan(material)).toEqual(first);
});

test('project chat generates and persists AI replies with retryable failure', async () => {
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  try {
    const p = createProject({ name: '周末探店', type: 'general' });
    const photo = (await saveMaterialFile({
      filename: 'latte.jpg', kind: 'photo', bytes: new Uint8Array([1, 2, 3]),
      projectId: p.id, capturedAt: '2026-12-13T04:00:00Z', clientId: 'latte',
    })).material;
    saveScan(photo.id, fingerprint(photo), { frames: [{ time: 0, text: '手冲咖啡', labels: ['coffee'] }] });

    const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
    setAgentOverride(fakeAgent({
      answer: (prompt) => {
        expect(prompt).toContain('手冲咖啡');
        return '收到这组咖啡照片，已经按今天归类整理好了，要不要做成一条 15 秒探店短片？';
      },
    }));
    const r1 = await fetch(`${srv.url}/api/projects/${p.id}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '帮我整理一下今天拍的咖啡', materialIds: [photo.id] }),
    });
    expect(r1.status).toBe(200);
    const reply = await completedReply(await r1.json());
    expect(reply.text).toContain('咖啡照片');
    expect(reply.materialIds).toEqual([photo.id]);

    const r2 = await fetch(`${srv.url}/api/projects/${p.id}/replies`, {
      headers: { Authorization: `Bearer ${srv.token}` },
    });
    expect(r2.status).toBe(200);
    const list = await r2.json();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(reply.id);

    // Delivery succeeded even when generation subsequently failed.
    setAgentOverride(fakeAgent({ answer: () => { throw new Error('offline'); } }));
    const r3 = await fetch(`${srv.url}/api/projects/${p.id}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '再补一句', materialIds: [photo.id] }),
    });
    expect(r3.status).toBe(200);
    const failed = await completedReply(await r3.json());
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('重试');
  } finally {
    srv.stop();
  }
});
