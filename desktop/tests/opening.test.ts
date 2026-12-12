import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { materialUsages, saveMaterialFile } from '../server/materials';
import { home } from '../server/paths';
import { waitForJob } from '../server/production/jobs';
import { locateInserts } from '../server/production/opening';
import { createProject } from '../server/projects';
import { resetStoresForTest, stores } from '../server/store';
import { makeFixtures } from './fixtures/make-fixtures';
import { fakeAgent, freshHome, writeCaptions } from './helpers';

let srv: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); setAgentOverride(fakeAgent()); srv = startServer({ port: 0, hostname: '127.0.0.1' }); });
afterEach(() => { srv.stop(); setAgentOverride(null); });

function setup() {
  const projectId = createProject({ name: '操作演示', type: 'personal-ip' }).id;
  stores.works.put({ id: 'wrk_opening', projectId, title: '先看演示', script: '这是操作的全过程。', topicId: null,
    takeFile: null, currentVersion: null, versions: [], comments: [], createdAt: '', transcript: null });
  return projectId;
}

const post = (data: object, action = 'motion') => fetch(srv.url + '/api/works/wrk_opening/' + action, {
  method: 'POST', headers: { Authorization: 'Bearer ' + srv.token },
  body: JSON.stringify({ direction: '', voice: 'mac', images: [], ...data }),
});
const asset = async (projectId: string, file: string, kind: 'video' | 'screenshot', bytes: Uint8Array = new Uint8Array([1])) =>
  (await saveMaterialFile({ projectId, filename: file, kind, bytes, capturedAt: '', clientId: file })).material.id;

test.skipIf(!process.env.TEST_MOTION)('required footage rejects invalid sources before starting an agent', async () => {
  const p = setup();
  const video = { materialId: await asset(p, 'a.mp4', 'video'), kind: 'video', start: 0, end: 3 };
  const foreign = await asset('other', 'b.mp4', 'video');
  const photo = { materialId: await asset(p, 'a.png', 'screenshot'), kind: 'image', start: 0, end: 2 };
  for (const opening of [[{ ...video, materialId: foreign }], [{ ...video, start: -1 }], [{ ...video, end: 16 }],
    [{ ...video, start: 4 }], [video, photo], [photo, photo], [{ ...video, materialId: 'missing' }]]) {
    expect((await post({ opening })).status).toBe(400);
  }
  expect((await post({ opening: [photo], images: [photo.materialId] })).status).toBe(400);
  expect(stores.jobs.all()).toHaveLength(0);
});

function ffmpeg(args: string[]) {
  const p = Bun.spawnSync(['ffmpeg', '-v', 'error', ...args]);
  if (p.exitCode) throw new Error(p.stderr.toString());
  return p.stdout;
}

function frame(file: string, t: number, composed = false) {
  const crop = composed ? 'crop=1080:608:0:656,' : '';
  return ffmpeg(['-ss', String(t), '-i', file, '-frames:v', '1', '-vf', crop + 'scale=80:45', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
}

test.skipIf(!process.env.TEST_MOTION)('real video trim + audio, image order, source links, reload and final cut', async () => {
  const p = setup();
  const { take, image } = await makeFixtures(home());
  const clip = { materialId: await asset(p, 'capture.mp4', 'video', readFileSync(take)), kind: 'video' as const, start: 0.5, end: 11.5 };
  let calls = 0;
  setAgentOverride(fakeAgent({ act: ({ cwd }) => {
    calls++;
    writeCaptions(cwd);
    writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify([{ id: 'story', visual: '演示结束', caption: '这是操作的全过程。', seconds: 4 }]));
    writeFileSync(join(cwd, 'shared/story.mjs'), `export function frame(c,t) {
      c.fillStyle='#14263e'; c.fillRect(0,0,1080,1920);
      c.fillStyle='#f5af49'; c.fillRect(160,700,160+130*t,390);
      c.fillStyle='white'; c.font='60px sans-serif'; c.fillText("Creative Studio",160,640);
    }`);
  } }));
  const run = async (data: object, action?: string) => {
    const response = await post(data, action);
    expect(response.status).toBe(200);
    return waitForJob((await response.json()).id);
  };
  const bad = await run({ opening: [{ ...clip, end: 14 }] });
  expect(bad.status).toBe('failed');
  expect(calls).toBe(0);
  const draft = await run({ opening: [clip] });
  if (draft.status !== 'done') throw Error(draft.error);
  resetStoresForTest();
  const work = () => stores.works.get('wrk_opening')!;
  const first = work().versions[0];
  expect(first.edit.segments[0].original).toEqual(clip);
  expect(first.edit.segments[1].src.start).toBe(11);
  expect(materialUsages(clip.materialId)[0]).toMatchObject({ segmentId: first.edit.segments[0].id, atSec: 0 });
  expect(first.motion?.passed).toBe(true);
  const final = await run({ versionN: 1 }, 'motion-final');
  if (final.status !== 'done') throw Error(final.error);
  expect(calls).toBe(1);
  const file = work().versions[1].video!;
  for (const t of [0.1, 10.8]) {
    const a = frame(take, clip.start + t), b = frame(file, t, true);
    expect(b.length).toBe(80 * 45 * 3);
    expect(a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / b.length).toBeLessThan(9);
  }
  const samples = ffmpeg(['-ss', '1', '-i', file, '-t', '1', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const audio = new Int16Array(samples.buffer, samples.byteOffset, samples.length / 2);
  expect(audio.filter((x, i) => i > 0 && x > 0 && audio[i - 1] <= 0).length).toBeCloseTo(440, -1);
  console.log('实拍合成样片', file);
  const still = (materialId: string) => ({ materialId, kind: 'image' as const, start: 0, end: 2 });
  const one = still(await asset(p, 'one.png', 'screenshot', readFileSync(image)));
  const two = still(await asset(p, 'two.png', 'screenshot', ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=320x240', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'])));
  const redo = await run({ versionN: 2, opening: [one, two] });
  if (redo.status !== 'done') throw Error(redo.error);
  const third = work().versions[2];
  expect(third.edit.segments.map(s => s.original)).toEqual([one, two, undefined]);
  const red = (t: number) => frame(third.video!, t).filter((v, i) => i % 3 === 0 && v > 230).length;
  expect(red(3)).toBeGreaterThan(red(1));
  expect(materialUsages(two.materialId)[0]).toMatchObject({ atSec: 2 });
  rmSync(join(home(), 'materials', stores.materials.get(two.materialId)!.file!));
  expect((await post({ versionN: 3, opening: [one, two] })).status).toBe(400);
  const replacement = await asset(p, 'replacement.png', 'screenshot', readFileSync(image));
  const before = calls;
  const preview = await post({ voice: undefined, segmentId: 'original_1', materialId: replacement }, 'versions/3/assets/preview');
  expect(preview.headers.get('content-type')).toBe('video/mp4');
  expect((await preview.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  expect(work().currentVersion).toBe(3);
  const res = await post({ voice: undefined, segmentId: 'original_1', materialId: replacement }, 'versions/3/assets/edit');
  const changed = await waitForJob((await res.json()).id);
  expect(changed.status, changed.error).toBe('done');
  const fourth = work().versions[3];
  expect(fourth.changedSegmentIds).toEqual(['original_1']);
  expect(fourth.edit.segments[1].original?.materialId).toBe(replacement);
  expect(work().versions[2].edit.segments[1].original).toEqual(two);
  expect(frame(fourth.video!, 3).equals(frame(third.video!, 3))).toBe(false);
  expect(calls).toBe(before);
}, 180000);

test('sentence binding distinguishes repeated text and rejects a merged shot', () => {
  const script = '欢迎。欢迎。结束！';
  const insert = { materialId: 'abc', kind: 'image' as const, start: 0, end: 2, sentence: 1 };
  const board = ['欢迎。', '欢迎。', '结束！'].map(caption => ({ caption }));
  expect(locateInserts(script, board, [insert])[0].shot).toBe(1);
  expect(() => locateInserts(script, [{ caption: script }], [insert])).toThrow('第 2 句');
});

test.skipIf(!process.env.TEST_MOTION)('placed image and muted clip follow the exact sentence; narration survives finalization', async () => {
  const project = setup();
  const lines = ['我们先来看看。', '打开会话监控。', '接着看详细信息。', '最后确认一下。'];
  const script = lines.join('');
  stores.works.update('wrk_opening', w => ({ ...w, script }));
  const { take } = await makeFixtures(home());
  const red = ffmpeg(['-f','lavfi','-i','testsrc2=s=320x320,drawbox=x=140:y=140:w=40:h=40:color=red:t=fill','-frames:v','1','-f','image2pipe','-vcodec','png','-']);
  const photo = { sentence: 1, materialId: await asset(project, 'red.png', 'screenshot', red), kind: 'image' as const, start: 0, end: 2 };
  const clip = { sentence: 2, materialId: await asset(project, 'clip.mp4', 'video', readFileSync(take)), kind: 'video' as const, start: 2, end: 7 };
  for (const inserts of [[{...photo,sentence:4}], [photo,{...clip,sentence:1}], [photo,{...photo,sentence:2}]]) {
    expect((await post({ script, inserts })).status).toBe(400);
  }
  expect((await post({ script, opening: [clip], inserts: [clip] })).status).toBe(400);
  expect((await post({ inserts: [clip] })).status).toBe(409);
  const original = stores.works.get('wrk_opening');
  setAgentOverride(fakeAgent({ act({ cwd }) {
    expect(readFileSync(join(cwd, 'brief.md'), 'utf8')).toContain('参考稿必须逐字保留');
    writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify([{ id: 'short', caption: '改写了。', visual: '演示', seconds: 3 }]));
  } }));
  const rejected = await post({ script, inserts: [clip] });
  expect(rejected.status).toBe(200);
  const failed = await waitForJob((await rejected.json()).id);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('分镜旁白与已确认的脚本不一致');
  expect(stores.works.get('wrk_opening')).toEqual(original);

  let calls = 0;
  setAgentOverride(fakeAgent({ act({cwd}) {
    calls++;
    const shots = lines.map((caption, i) => ({ caption, id: 's' + i, seconds: 3, visual: '测试' }));
    writeCaptions(cwd);
    writeFileSync(join(cwd,'storyboard.json'),JSON.stringify(shots));
    for (const s of shots) writeFileSync(join(cwd,'shared',s.id+'.mjs'), `export function frame(c,t){
      c.fillStyle='#124073'; c.fillRect(0,0,1080,1920); c.fillStyle='#fafafa'; c.fillRect(175,1520,300+t*90,90);
      c.fillStyle='#20b080'; c.fillRect(168,300,600,300+t*50);
      c.fillStyle='white'; c.font='72px sans-serif'; for(let i=0;i<5;i++) c.fillText('Shizhen | Studio',120,270+215*i)
    }`);
  } }));
  const render = async (body: object, action?: string) => {
    const r = await post(body, action);
    if (!r.ok) throw Error(await r.text());
    const job = await waitForJob((await r.json()).id);
    if (job.status !== 'done') throw Error(job.error);
    resetStoresForTest();
    return stores.works.get('wrk_opening')!.versions.at(-1)!;
  };
  const draft = await render({ script, inserts: [clip, photo] });
  expect(draft.edit.segments.map(s=>s.original)).toEqual([undefined,photo,clip,undefined]);
  expect(materialUsages(photo.materialId)[0]).toMatchObject({ atSec: 3 });
  expect(draft.motion!.passed, draft.motion!.report.join(' ')).toBe(true);
  const final = await render({versionN:1}, 'motion-final');
  expect(final.edit.segments).toEqual(draft.edit.segments);
  expect(calls).toBe(1);
  const base = join(final.motion!.source,'projects/demo/film/builds/latest/film.mp4');
  const audio = (file: string) => ffmpeg(['-i',file,'-map','0:a','-c:a','copy','-f','adts','-']);
  expect(audio(base).equals(audio(final.video!))).toBe(true);
  const pixel = (t:number, file=final.video!) => ffmpeg(['-ss', String(t), '-i', file, '-frames:v','1','-vf','crop=20:20:540:720,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-'])[0];
  expect(pixel(2.96)).toBeLessThan(100);
  expect(pixel(3)).toBeGreaterThan(235);
  expect(pixel(5.96)).toBeGreaterThan(235);
  expect(pixel(9)).toBeLessThan(100);
  expect(frame(final.video!,7.5).equals(frame(base,7.5))).toBe(false);
  const blue = ffmpeg(['-f', 'lavfi', '-i', 'color=blue:s=320x320', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
  const mid = await asset(project, 'blue.png', 'screenshot', blue);
  const sample = await post({ voice: undefined, segmentId: 's1', materialId: mid }, 'versions/2/assets/preview');
  expect(sample.status).toBe(200);
  const preview = join(home(), 'preview.mp4');
  writeFileSync(preview, new Uint8Array(await sample.arrayBuffer()));
  expect(pixel(.5, preview)).toBeLessThan(50);
  expect(audio(preview).length).toBeGreaterThan(1000);
  expect(calls).toBe(1);
  const combined = await render({versionN:2, script, opening:[photo], inserts:[clip]});
  expect(combined.edit.segments[3].original).toEqual(clip);
  expect(combined.edit.segments[3].src.start).toBe(8);
},180000);
