import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../server/http/app';
import { coverSize } from '../server/coverSize';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { materialPath } from '../server/materials';
import { compareFilm } from '../server/media/compare';
import { home } from '../server/paths';
import { startFilm, continueFilm } from '../server/production/agentFilm';
import { waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import type { Version } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0 }); });
afterEach(() => { server.stop(); setAgentOverride(null); });
const api = (path: string, method = 'GET', data?: object) => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: data instanceof FormData ? data : JSON.stringify(data),
});

test('a document moves from freeplay, keeps its bytes after rename and can be deleted', async () => {
  const space = await (await api('freeplay/agent', 'PATCH', { agent: 'bp', model: 'a/b' })).json();
  expect((await (await api('spaces')).json())[0].settings.production).toEqual({ agent: 'bp', model: 'a/b' });
  const target = createProject({ name: '读书', type: 'general' });
  const form = new FormData();
  form.set('file', new File(['%PDF-1.4'], 'book.pdf')); form.set('projectId', space.id);
  form.set('kind', 'document'); form.set('clientId', 'pdf');
  const m = await (await api('materials', 'POST', form)).json();
  const path = 'materials/' + m.id;
  expect((await api(path, 'PATCH', { projectId: 'bad' })).status).toBe(400);
  expect(await (await api(path, 'PATCH', { filename: '讲义', projectId: target.id })).json())
    .toMatchObject({ filename: '讲义', projectId: target.id });
  expect(await (await api(path + '/file')).text()).toBe('%PDF-1.4');
  expect((await api(path, 'DELETE')).ok).toBe(true);
  expect(existsSync(materialPath(m))).toBe(false);
  expect(stores.materials.get(m.id)).toBeUndefined();
});

test('cover follows landscape, portrait and platform', () => {
  const v = { aspectRatio: '1080:1920' } as Version;
  expect(coverSize(v, 'douyin').ratio).toBe('9:16');
  expect(coverSize(v, 'xiaohongshu').ratio).toBe('3:4');
  expect(coverSize(v, 'bilibili').ratio).toBe('16:9');
  expect(coverSize({ ...v, aspectRatio: '1920:1080' }, 'export').ratio).toBe('16:9');
});

test('assistant shares a frame, asks and receives an interruption; discussion adds no video', async () => {
  const p = createProject({ name: '风景', type: 'general' });
  const ready = Promise.withResolvers<void>();
  let reply = '';
  setAgentOverride(fakeAgent({ async act({ cwd, signal, onLog }) {
    onLog?.('{"type":"item.started","item":{"type":"command_execution","command":"ffmpeg private"}}');
    writeFileSync(join(cwd, 'frame.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    await runCommand(['bun','studio.mjs','preview','frame.png','构图'], cwd, 5000, undefined, signal);
    ready.resolve();
    reply = (await runCommand(['bun','studio.mjs','ask','要横屏吗？'], cwd, 6000, undefined, signal)).stdout;
    writeFileSync(join(cwd, 'out/reply.txt'), '好的，先讨论。');
  } }));
  const job = startFilm(p.id, '先聊构图', []);
  await ready.promise;
  const logs = () => stores.jobs.get(job.id)!.log;
  for (let i = 0; i < 60 && !logs().some(l => l.includes('横屏')); i++) await Bun.sleep(50);
  expect(logs()).toContain('等你回复：要横屏吗？');
  const visible = await (await api('jobs/' + job.id)).json();
  expect(visible.log).toEqual(['等你回复：要横屏吗？']);
  expect(logs().join('')).not.toContain('private');
  const preview = logs().find(l => l.startsWith('preview:'))!.slice(8);
  expect((await api('works/' + job.workId + '/previews/' + preview)).ok).toBe(true);
  expect((await api('jobs/' + job.id + '/message', 'POST', { message: '横屏' })).ok).toBe(true);
  expect((await waitForJob(job.id)).status).toBe('done');
  expect(reply).toContain('横屏');
  const turns = stores.works.conversation(job.workId!);
  expect(turns[0].reply).toContain('收到');
  expect(turns.at(-1)).toMatchObject({ message: '', reply: '好的，先讨论。' });
  expect(turns[1]).toMatchObject({ message: '横屏', question: '要横屏吗？', reply: '' });
  expect(stores.works.get(job.workId!)?.versions).toEqual([]);
}, 10000);

test.skipIf(!process.env.TEST_MOTION)('CEO R1: only shot 3 requested; actual three red-to-blue changes and audio-only differences', async () => {
  const p = createProject({ name: '色彩', type: 'general' });
  const synth = (cwd: string, color: string, frequency: number, path: string) =>
    runCommand(['ffmpeg','-v','error','-f','lavfi','-i','color=' + color + ':s=320x180:r=30:d=3','-f','lavfi','-i',
      'sine=duration=3:frequency=' + frequency,'-c:v','libx264','-c:a','aac', path], cwd, 10000);
  let first = true;
  setAgentOverride(fakeAgent({ async act({ cwd }) {
    await synth(cwd, first ? 'red' : 'blue', 440, 'out/video.mp4');
    first = false;
    writeFileSync(join(cwd, 'out/shots.json'), JSON.stringify([0,1,2].map(start => ({ start, end: start + 1, description: '同一描述' }))));
  } }));
  const job = startFilm(p.id, '色块', []);
  await waitForJob(job.id);
  const w = stores.works.get(job.workId!)!;
  const next = continueFilm(w, { message: '只改第三段', versionN: 1, mentions: ['shot:shot-3'] });
  expect((await waitForJob(next.id)).status).toBe('done');
  const version = stores.works.version(w.id, 2)!;
  expect(version.changedSegmentIds).toEqual(['shot-1','shot-2','shot-3']);
  expect(version.outsideSegmentIds).toEqual(['shot-1','shot-2']);
  const audio = join(home(), 'audio.mp4');
  await synth(home(), 'blue', 660, audio);
  const compare = (path: string) => compareFilm(version, path, version.edit.segments, [], new AbortController().signal);
  expect((await compare(version.video!)).changedSegmentIds).toEqual([]);
  expect((await compare(audio)).changedSegmentIds).toEqual(version.changedSegmentIds);
}, 20000);
