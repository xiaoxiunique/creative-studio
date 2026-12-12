import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { startServer } from '../server/http/app';
import { saveMaterialFile } from '../server/materials';
import { createProject } from '../server/projects';
import { waitForJob } from '../server/production/jobs';
import { narrate } from '../server/production/narrate';
import { takePath, versionAssets } from '../server/assets';
import { resetStoresForTest, stores } from '../server/store';
import { freshHome } from './helpers';

let srv: ReturnType<typeof startServer>;
beforeEach(() => {
  freshHome();
  srv = startServer({ port: 0, hostname: '127.0.0.1' });
});
afterEach(() => srv.stop());

const edit = (n: number, data: object, action = 'edit') => fetch(srv.url + '/api/works/wrk_asset/versions/' + n + '/assets/' + action, {
  method: 'POST', headers: { Authorization: 'Bearer ' + srv.token }, body: JSON.stringify(data),
});
const read = () => stores.works.get('wrk_asset')!;

test.skipIf(!process.env.TEST_MOTION)('Mac narration → image → dub → replace one occurrence, keeping old media', async () => {
  const p = createProject({ name: '测试', type: 'personal-ip' });
  stores.works.put({ id: 'wrk_asset', projectId: p.id, title: '资产测试', script: '这是第一句话。这里开始第二句。',
    topicId: null, currentVersion: null, versions: [], takeFile: null, transcript: null, comments: [], createdAt: '' });
  const image = async (name: string, projectId = p.id) => (await saveMaterialFile({
    filename: name + '.png', clientId: name, projectId, capturedAt: '', kind: 'screenshot',
    bytes: Bun.spawnSync(['magick', '-size', '128x128', 'xc:' + name, 'png:-']).stdout,
  })).material.id;
  const one = await image('red'), two = await image('blue'), foreign = await image('green', 'other');
  await narrate('wrk_asset', [], () => {});
  const base = read().versions[0];
  const bytes = readFileSync(base.video!);
  const segmentId = base.edit.segments[0].id;
  const change = async (n: number, data: object) => {
    const response = await edit(n, data);
    expect(response.status).toBe(200);
    const job = await waitForJob((await response.json()).id);
    expect(job.status, job.error).toBe('done');
    resetStoresForTest();
    return read().versions.at(-1)!;
  };
  expect((await edit(1, { segmentId, materialId: foreign })).status).toBe(400);
  expect((await edit(1, { voice: 'mac' })).status).toBe(400);
  expect((await edit(1, { segmentId: 'wrong', materialId: one })).status).toBe(400);
  const sample = async (data: object, mime: string) => {
    const res = await edit(1, data, 'preview');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(mime);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const probe = Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type:format=duration',
      '-of', 'json', 'pipe:0'], { stdin: new Uint8Array(await res.arrayBuffer()) });
    expect(probe.exitCode).toBe(0);
    return JSON.parse(probe.stdout.toString());
  };
  expect((await edit(1, { segmentId, materialId: foreign }, 'preview')).status).toBe(400);
  const sound = await sample({ voice: 'meijia' }, 'audio/mp4');
  expect(sound.streams).toEqual([{ codec_type: 'audio' }]);
  const second = base.edit.segments[1];
  const preview = await sample({ segmentId: second.id, materialId: one }, 'video/mp4');
  expect(preview.streams).toEqual([{ codec_type: 'video' }, { codec_type: 'audio' }]);
  expect(Math.abs(Number(preview.format.duration) - (second.src.end - second.src.start))).toBeLessThan(.12);
  expect(read().versions).toEqual([base]);
  expect(stores.jobs.all()).toHaveLength(0);
  const a = await change(1, { segmentId, materialId: one });
  expect(a.changedSegmentIds).toEqual([segmentId]);
  expect(a.edit.segments[1]).toEqual(base.edit.segments[1]);
  expect((await edit(1, { voice: 'meijia' })).status).toBe(409);
  expect((await edit(1, { voice: 'meijia' }, 'preview')).status).toBe(409);
  const b = await change(2, { voice: 'meijia' });
  expect(b.edit).toEqual(a.edit);
  expect(takePath(read(), b)).not.toBe(takePath(read(), a));
  expect(versionAssets(read(), b).flatMap(g => g.items).find(i => i.kind === 'audio')?.text).toContain('美佳');
  const c = await change(3, { segmentId, overlayIndex: 0, materialId: two });
  expect(c.edit.segments[0].overlays[0].materialId).toBe(two);
  expect(c.dub).toEqual(b.dub);
  const audio = (file: string) => Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', file, '-map', '0:a', '-c', 'copy', '-f', 'adts', '-']).stdout;
  expect(audio(b.video!).length).toBeGreaterThan(1000);
  expect(audio(b.video!).equals(audio(a.video!))).toBe(false);
  expect(audio(b.video!).equals(audio(c.video!))).toBe(true);
  expect(readFileSync(base.video!).equals(bytes)).toBe(true);
  expect(read().versions[1].edit.segments[0].overlays[0].materialId).toBe(one);
}, 90000);
