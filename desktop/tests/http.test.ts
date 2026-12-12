import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { workDir } from '../server/paths';
import { setProductionOverrides } from '../server/production/produce';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import type { StudioEvent } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

let srv: ReturnType<typeof startServer>;
const auth = () => ({ Authorization: `Bearer ${srv.token}` });
const api = (path: string, init: RequestInit = {}) =>
  fetch(srv.url + path, { ...init, headers: { ...auth(), ...(init.headers ?? {}) } });

beforeEach(() => {
  freshHome();
  setProductionOverrides({ transcribe: async () => [], render: async () => {}, probe: async () => 10 });
  srv = startServer({ port: 0, hostname: '127.0.0.1' });
});
afterEach(() => { srv.stop(); setAgentOverride(null); setProductionOverrides({}); });

test('health without token', async () => {
  const r = await fetch(srv.url + '/api/health');
  expect(r.status).toBe(200);
  expect((await r.json()).name).toBe('shizhen');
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

test('revise returns job and event arrives', async () => {
  seedWork();
  setAgentOverride(fakeAgent({ act: ({ cwd }) => {
    const p = join(cwd, 'edit.json');
    const e = JSON.parse(require('node:fs').readFileSync(p, 'utf8'));
    e.segments[1].caption = '新的';
    writeFileSync(p, JSON.stringify(e));
  } }));
  const events: StudioEvent[] = [];
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}/ws?token=${srv.token}`);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => events.push(JSON.parse(String(m.data)));
  const job = await (await api('/api/works/wrk_h/revise', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ versionN: 1, segmentIds: ['sb'], instruction: '改一下' }) })).json();
  expect(job.kind).toBe('revise');
  for (let i = 0; i < 50 && !events.some((e) => e.type === 'work'); i++) await Bun.sleep(20);
  ws.close();
  expect(events.some((e) => e.type === 'job' && e.id === job.id)).toBe(true);
  expect(events).toContainEqual({ type: 'work', id: 'wrk_h' });
  expect(stores.works.get('wrk_h')!.versions.length).toBe(2);
});

test('unknown work 404', async () => {
  const r = await api('/api/works/wrk_none');
  expect(r.status).toBe(404);
  expect((await r.json()).error).toContain('未找到');
});

test('pairing from localhost returns link', async () => {
  const r = await api('/api/pairing');
  expect(r.status).toBe(200);
  const p = await r.json();
  expect(p.token).toBe(srv.token);
  expect(p.urls.length).toBeGreaterThan(0);
  expect(p.link).toStartWith('shizhen://pair?url=');
});
