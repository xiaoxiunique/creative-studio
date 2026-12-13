import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { saveMaterialText } from '../server/materials';
import { waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { fakeAgent, freshHome } from './helpers';

beforeEach(freshHome);
afterEach(() => setAgentOverride(null));

test.skipIf(!process.env.TEST_MOTION)('real ffmpeg deliveries reuse a workspace and send frame, region, history and notes without changing v1', async () => {
  const p = createProject({ name: '测试', type: 'personal-ip' });
  const note = saveMaterialText({ projectId: p.id, kind: 'note', text: '周末', capturedAt: '', clientId: 'n' }).material;
  const roots: string[] = [];
  const requests: any[] = [];
  setAgentOverride(fakeAgent({ async act({ cwd }) {
    roots.push(cwd);
    requests.push(JSON.parse(readFileSync(join(cwd, 'request.json'), 'utf8')));
    expect(existsSync(join(cwd, 'out/video.mp4'))).toBe(false);
    if (roots.length === 3) return;
    await runCommand(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=' + (roots.length === 1 ? 'blue' : 'red') + ':s=320x180:r=24:d=2',
      '-f', 'lavfi', '-i', 'sine=duration=2', '-c:v', 'libx264', '-c:a', 'aac', 'out/video.mp4'], cwd, 10000);
    writeFileSync(join(cwd, 'out/shots.json'), JSON.stringify([
      { start: 0, end: 1, description: '风景' }, { start: 1, end: 2, description: '结尾' }]));
  } }));
  const server = startServer({ port: 0, hostname: '127.0.0.1' });
  const post = async (path: string, data: object) => fetch(server.url + '/api/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify(data),
  }).then(r => r.json());
  try {
    const first = await post('projects/' + p.id + '/brief', { brief: '自由剪辑', materialIds: [note.id] });
    expect((await waitForJob(first.id)).status).toBe('done');
    const v1 = stores.works.version(first.workId, 1)!;
    const original = readFileSync(v1.video!);
    const path = 'works/' + first.workId;
    await post(path + '/comments', { versionN: 1, text: '换图', atSec: 1.5 });
    const second = await post(path + '/chat', { message: '换图', versionN: 1, mentions: ['region:45:10:20:200:300', 'range:30:60'] });
    expect((await waitForJob(second.id)).status).toBe('done');
    expect(roots[1]).toBe(roots[0]);
    expect(requests[1]).toMatchObject({ baseVersion: 1, history: [{ message: '自由剪辑' }], comments: [{ atSec: 1.5 }],
      references: [{ at: 1.5, segment: { start: 1, end: 2 }, box: [10,20,200,300] }, { at: 1, end: 2 }] });
    expect(existsSync(join(roots[1], requests[1].references[0].file))).toBe(true);
    expect(readFileSync(v1.video!)).toEqual(original);
    expect(stores.works.version(first.workId, 2)).toMatchObject({ parent: 1, changedSegmentIds: ['shot-2'], materialIds: [note.id] });
    const missing = await post(path + '/chat', { message: '再做', versionN: 2 });
    expect((await waitForJob(missing.id)).error).toContain('video.mp4');
    expect(stores.works.get(first.workId)?.currentVersion).toBe(2);
    const restored = await post(path + '/current', { versionN: 1 });
    expect(restored.currentVersion).toBe(1);
    const retry = await post(path + '/chat', { message: '从第一版继续', versionN: 1, at: 1.5 });
    expect((await waitForJob(retry.id)).status).toBe('done');
    expect(stores.works.version(first.workId, 3)?.parent).toBe(1);
    expect(readFileSync(join(roots[3], 'previous/video.mp4'))).toEqual(original);
    expect(requests[3].references[0].segment.description).toBe('结尾');
    expect(requests[3].history).toHaveLength(2);
  } finally { server.stop(); }
}, 30000);
