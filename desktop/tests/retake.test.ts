import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { onEvent, waitForJob } from '../server/production/jobs';
import { database } from '../server/db';
import { createProject } from '../server/projects';
import { retakeRequest } from '../server/production/retake';
import { generatePublish } from '../server/writing';
import { stores } from '../server/store';
import { fakeAgent, freshHome, writeCaptions } from './helpers';

beforeEach(freshHome);
afterEach(() => setAgentOverride(null));

function timestamps(path: string) {
  const result = Bun.spawnSync(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'packet=pts_time', '-of', 'csv=p=0', path]);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim().split('\n').sort();
}

function captionMask(path: string, time: number) {
  const result = Bun.spawnSync(['ffmpeg', '-v', 'error', '-ss', String(time), '-i', path, '-frames:v', '1',
    '-vf', 'crop=1080:160:0:1600,format=gray', '-f', 'rawvideo', '-']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.length).toBe(1080 * 160);
  return result.stdout.map(p => p > 125 ? 1 : 0);
}

function stream(path: string, time?: number) {
  const args = time == null ? ['-map', '0:a', '-c:a', 'copy', '-f', 'adts']
    : ['-ss', String(time), '-frames:v', '1', '-vf', 'scale=108:192', '-f', 'rawvideo'];
  const result = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', path, ...args, '-']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.length).toBeGreaterThan(0);
  return result.stdout;
}

test.skipIf(!process.env.TEST_MOTION)('retake preview renders the selected subtitle layer without shipping preview files', async () => {
  const p = createProject({ name: '预览', type: 'personal-ip' });
  const w = stores.works.put({ id: 'wrk_preview', projectId: p.id, title: '预览', script: '给这一镜换个颜色。',
    topicId: null, takeFile: null, currentVersion: null, versions: [], comments: [], createdAt: '', transcript: null });
  const scene = (color: string) => `export function frame(c,t) {
    c.fillStyle='${color}'; c.fillRect(0,0,1080,1920);
    c.fillStyle='#fff'; for(let i=0;i<7;i++) c.fillRect(100+i*130,540,75,300+120*Math.sin(i+t));
  }`;
  const captions = (color: string) => `export function caption(c,t,d,text,id) {
    if (text !== '${w.script}' || id !== 'intro') throw Error('wrong caption');
    c.fillStyle='${color}'; c.fillRect(100,1500,880,200);
    c.fillStyle='black'; c.font='60px sans-serif'; c.fillText(text,240,1620);
  }`;
  let stage = '';
  setAgentOverride(fakeAgent({ act({ cwd, allowCommands, prompt }) {
    if (!existsSync(join(cwd, 'shot.json'))) {
      writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify([{ id: 'intro', seconds: 3, caption: w.script, visual: '色条' }]));
      writeFileSync(join(cwd, 'shared/intro.mjs'), scene('#25375a'));
      writeFileSync(join(cwd, 'shared/captions.mjs'), captions('#00ff00'));
      return;
    }
    stage = cwd;
    expect(allowCommands).toBe(true);
    expect(prompt).toContain('bun preview.mjs');
    const { lockCaptions } = JSON.parse(readFileSync(join(cwd, 'shot.json'), 'utf8'));
    if (lockCaptions) writeFileSync(join(cwd, 'scene.mjs'), scene('#904028'));
    // An unwanted captions.mjs must be ignored while locked. Otherwise this is a subtitle-only edit.
    writeFileSync(join(cwd, 'captions.mjs'), captions('#ff0000'));
    const run = Bun.spawnSync(['bun', 'preview.mjs'], { cwd });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const sheet = join(cwd, '.preview/projects/demo/film/prev/intro_sheet.png');
    expect(existsSync(sheet)).toBe(true);
    expect(run.stdout.toString()).toContain(sheet);
    // Sample inside the caption strip, away from the glyphs, in each of the three frames.
    for (const x of [70, 550, 1030]) {
      const pixel = Bun.spawnSync(['magick', sheet, '-crop', '1x1+' + x + '+700', '-depth', '8', 'rgb:-']);
      expect(pixel.exitCode).toBe(0);
      expect(pixel.stdout[lockCaptions ? 1 : 0]).toBeGreaterThan(240);
      expect(pixel.stdout[lockCaptions ? 0 : 1]).toBeLessThan(15);
    }
  } }));
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  const complete = async (action: string, body: object) => {
    const response = await fetch(srv.url + '/api/works/' + w.id + '/' + action, {
      method: 'POST', headers: { Authorization: 'Bearer ' + srv.token }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    const job = await waitForJob((await response.json()).id);
    expect(job.status, job.error).toBe('done');
    return stores.works.get(w.id)!.versions.at(-1)!;
  };
  try {
    let version = await complete('motion', { voice: 'mac', images: [], direction: '' });
    for (const lockCaptions of [true, false]) {
      stage = '';
      version = await complete('motion-shot', { versionN: version.n, segmentId: 'intro', instruction: '换颜色', lockCaptions });
      expect(stage).not.toBe('');
      expect(existsSync(join(stage, '.preview'))).toBe(false);
      const film = join(version.motion!.source, 'projects/demo/film');
      for (const file of ['prev', '.preview', 'layers', 'preview.mjs', 'shared/.scene.mjs', 'shared/.captions.mjs'])
        expect(existsSync(join(film, file))).toBe(false);
    }
  } finally { srv.stop(); }
}, 90000);

test.skipIf(!process.env.TEST_MOTION)('rewrite narration → retake one shot → cancel / resume → verify original audio and surrounding frames → finalize', async () => {
  const p = createProject({ name: '局部重做', type: 'personal-ip' });
  const board = ['one', 'middle', 'end'].map((id, i) => ({
    id, caption: ['从想法出发。', '画出分镜。', '再看成片。'][i], visual: '绘制分镜轨道', seconds: 2,
  }));
  const w = stores.works.put({ id: 'wrk_edit', projectId: p.id, title: '拾帧', script: '从一个最初的想法出发，先把分镜画出来，再把它变成成片。',
    topicId: null, takeFile: null, currentVersion: null, versions: [], comments: [], createdAt: '', transcript: null });
  const scene = (color: string) => `
    import {useFonts} from '../../../../lib/fonts.mjs';
    useFonts('pingfang');
    export function frame(c,t,dur) {
      c.fillStyle='${color}'; c.fillRect(0,0,1080,1920);
      c.font='bold 100px "PingFang SC"'; c.fillStyle='#ffffff';
      c.fillText('Studio',100,940);
      for(let i=0;i<5;i++) c.fillRect(100+175*i,1110,150,80+40*Math.sin(t*3+i));
    }`;
  let preview: Buffer;
  let runs = 0;
  setAgentOverride(fakeAgent({ act({ cwd }) {
    runs++;
    if (existsSync(join(cwd, 'shot.json'))) {
      const shot = JSON.parse(readFileSync(join(cwd, 'shot.json'), 'utf8'));
      expect(shot.caption).toBe(board[1].caption);
      expect(shot.reference).toEqual({ version: 1, frame: 10, file: 'reference.jpg', shot: 1 });
      expect(readFileSync(join(cwd, 'reference.jpg')).equals(preview)).toBe(true);
      expect(shot.lockCaptions).toBe(true);
      expect(existsSync(join(cwd, 'previous-captions.mjs'))).toBe(true);
      writeFileSync(join(cwd, 'captions.mjs'), 'throw Error("locked")');
      writeFileSync(join(cwd, 'shared/captions.mjs'), 'throw Error("locked")');
      expect(readFileSync(join(cwd, 'shared/ink.mjs'), 'utf8')).toContain('export const ink');
      writeFileSync(join(cwd, 'shared/ink.mjs'), 'throw Error("must not replace shared code")');
      expect(shot.instruction).toBe('换成蓝色');
      writeFileSync(join(cwd, 'scene.mjs'), scene('#0044cc'));
    } else {
      writeFileSync(join(cwd, 'shared/ink.mjs'), 'export const ink = "#fff";');
      writeCaptions(cwd);
      writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify(board));
      for (const s of board) writeFileSync(join(cwd, 'shared', s.id + '.mjs'), scene('#802222'));
    }
  } }));
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  const headers = { Authorization: 'Bearer ' + srv.token };
  const post = (path: string, data: object) => fetch(srv.url + '/api/works/' + w.id + '/' + path,
    { headers, method: 'POST', body: JSON.stringify(data) });
  const start = async (path: string, data: object) => {
    const res = await post(path, data);
    expect(res.status).toBe(200);
    return (await res.json()).id;
  };
  const complete = async (id: string) => {
    const job = await waitForJob(id);
    if (job.status !== 'done') throw new Error(job.error);
    return stores.works.get(w.id)!.versions.at(-1)!;
  };
  try {
    const draft = await complete(await start('motion', { voice: 'mac', images: [], direction: '' }));
    const rewritten = board.map(s => s.caption).join('');
    expect(stores.works.get(w.id)!.script).toBe(rewritten);
    expect(draft.edit.segments.map(s => s.caption).join('')).toBe(rewritten);
    const bytes = readFileSync(draft.video!);
    const note = await (await post('comments', { versionN: 1, atSec: 0, text: '首镜要更清楚' })).json();
    const frameUrl = srv.url + '/api/works/' + w.id + '/versions/1/frames/';
    expect((await fetch(frameUrl + '10')).status).toBe(401);
    expect((await fetch(frameUrl + '999999', { headers })).status).toBe(400);
    const frame = await fetch(frameUrl + '10', { headers });
    expect(frame.headers.get('Content-Type')).toBe('image/jpeg');
    preview = Buffer.from(await frame.arrayBuffer());
    const exact = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', draft.video!, '-vf', 'select=eq(n\\,10),scale=540:-2',
      '-frames:v', '1', '-q:v', '2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-']);
    expect(exact.exitCode).toBe(0);
    expect(preview.equals(exact.stdout)).toBe(true);
    const data = { versionN: 1, segmentId: 'middle', instruction: '换成蓝色', referenceFrame: 10 };
    for (const referenceFrame of [-1, '10', null, .1, Math.round(draft.edit.segments.at(-1)!.src.end * 30)])
      expect((await post('motion-shot', { ...data, referenceFrame })).status).toBe(400);
    expect((await post('motion-shot', { ...data, instruction: '  ' })).status).toBe(400);
    expect((await post('motion-shot', { ...data, segmentId: 'missing' })).status).toBe(400);
    expect((await post('motion-shot', { ...data, lockCaptions: 'true' })).status).toBe(400);
    const legacy = { ...w, currentVersion: 1, versions: [{ ...draft, motion: { ...draft.motion!, separateCaptions: undefined } }] };
    expect(retakeRequest(legacy, data).retake.lockCaptions).toBeFalsy();
    expect(() => retakeRequest(legacy, { ...data, lockCaptions: true })).toThrow('旧版');
    const cancelled = await start('motion-shot', data);
    const stop = await fetch(srv.url + '/api/jobs/' + cancelled + '/cancel', { method: 'POST', headers });
    expect(stop.status).toBe(200);
    expect((await waitForJob(cancelled)).status).toBe('cancelled');
    expect(stores.works.get(w.id)!.versions).toHaveLength(1);
    let blocked = '';
    const off = onEvent(event => {
      if (event.type !== 'job' || blocked || stores.jobs.get(event.id)?.log.at(-1) !== '制作 · 正在逐帧渲染这一镜') return;
      const row = database().query('SELECT data FROM render_checkpoints WHERE job_id = ?').get(event.id) as { data: string };
      blocked = join(JSON.parse(row.data).root, 'lib/build.mjs');
      renameSync(blocked, blocked + '.paused');
    });
    const jobId = await start('motion-shot', data);
    const failed = await waitForJob(jobId);
    off();
    if (!blocked) throw new Error(failed.error);
    expect(failed.resumeFrom).toBe('render');
    renameSync(blocked + '.paused', blocked);
    // Reproduce an older build's -shortest slice: the unchanged final shot lacks three frames.
    const root = join(blocked, '../..');
    const last = JSON.parse(readFileSync(join(root, 'parent.json'), 'utf8')).segments.at(-1);
    const slice = join(root, 'projects/demo/film/builds/v001', last.file);
    const short = Math.round(last.dur * 30) - 3;
    const trim = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', slice, '-map', '0:v', '-c', 'copy',
      '-frames:v', String(short), slice + '.short.mp4']);
    expect(trim.exitCode).toBe(0);
    renameSync(slice + '.short.mp4', slice);
    expect(timestamps(slice)).toHaveLength(short);
    const calls = runs;
    const fresh = await complete(await start('resume', { jobId }));
    expect(fresh.parent).toBe(draft.n);
    expect(fresh.note).toContain('参考 v1 的 0.33 秒');
    expect(fresh.motion?.separateCaptions).toBe(true);
    const mid = draft.edit.segments[1].src.start + .6;
    const mask = captionMask(draft.video!, mid);
    expect(mask.filter(p => p).length).toBeGreaterThan(1000);
    const diff = (other: Uint8Array) => mask.filter((p, i) => p !== other[i]).length;
    expect(diff(captionMask(fresh.video!, mid))).toBeLessThan(100);
    expect(fresh.changedSegmentIds).toEqual(['middle']);
    expect(fresh.motion!.source).not.toBe(draft.motion!.source);
    expect(readFileSync(join(fresh.motion!.source, 'projects/demo/film/shared/ink.mjs'), 'utf8')).toContain('export const ink');
    expect(fresh.edit.segments).toEqual(draft.edit.segments);
    expect(readFileSync(draft.video!).equals(bytes)).toBe(true);
    expect(timestamps(fresh.video!)).toEqual(timestamps(draft.video!));
    expect(timestamps(slice)).toHaveLength(short + 3);
    const tail = draft.edit.segments.at(-1)!.src.end - .05;
    expect(stream(fresh.video!, tail).equals(stream(draft.video!, tail))).toBe(true);
    expect(stream(fresh.video!).equals(stream(draft.video!))).toBe(true);
    for (const shot of draft.edit.segments) {
      const t = (shot.src.start + shot.src.end) / 2;
      expect(stream(fresh.video!, t).equals(stream(draft.video!, t))).toBe(shot.id !== 'middle');
    }
    expect((await post('motion-shot', data)).status).toBe(409);
    const final = await complete(await start('motion-final', { versionN: fresh.n }));
    expect(final.motion?.draft).toBe(false);
    expect(final.motion?.passed).toBe(true);
    expect(runs).toBe(calls);
    expect(final.motion?.separateCaptions).toBe(true);
    expect(diff(captionMask(final.video!, mid))).toBeLessThan(100);
    const getPackage = () => fetch(srv.url + '/api/works/' + w.id + '/publish', { headers });
    await generatePublish(w.id, { agent: fakeAgent({ answer: () => '{"title":"分镜","body":"从想法到成片","tags":[]}' }) });
    const pkg = await (await getPackage()).json();
    expect(pkg.videoUrl).toBe('/api/works/' + w.id + '/versions/' + final.n + '/video');
    expect(pkg.coverUrl).toBe('/api/works/' + w.id + '/versions/' + final.n + '/cover');
    expect(pkg.destination).toBe(p.settings.destination);
    expect(pkg.title).toBe('分镜');
    const first = { versionN: final.n, segmentId: 'one', instruction: '突出第一句' };
    const setScene = (code: string) => setAgentOverride(fakeAgent({ act({ cwd }) {
      writeFileSync(join(cwd, 'scene.mjs'), code);
    } }));
    setScene('export function frame(c){c.fillStyle="black";c.fillRect(0,0,1080,1920)}');
    const blank = await waitForJob(await start('motion-shot', first));
    expect(blank.status).toBe('failed');
    expect(blank.error).toContain('质检');
    expect(blank.error).toContain('第 1 镜');
    expect(stores.works.get(w.id)!.currentVersion).toBe(final.n);
    setScene(scene('#006600'));
    const edited = await complete(await start('motion-shot', first));
    expect(edited.motion?.draft).toBe(false);
    expect(edited.changedSegmentIds).toEqual(['one']);
    expect((await getPackage()).status).toBe(409);
    expect(timestamps(edited.video!)).toEqual(timestamps(final.video!));
    expect(stream(edited.video!).equals(stream(final.video!))).toBe(true);
    const parts = (motion: NonNullable<typeof final.motion>) => {
      const dir = join(motion.source, 'projects/demo/film/builds', motion.buildId!);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      return manifest.segments.slice(1).map((part: { file: string }) => Bun.hash(readFileSync(join(dir, part.file))));
    };
    expect(parts(edited.motion!)).toEqual(parts(final.motion!));
    setAgentOverride(fakeAgent({ act({ cwd }) {
      expect(JSON.parse(readFileSync(join(cwd, 'shot.json'), 'utf8')).lockCaptions).toBe(false);
      writeFileSync(join(cwd, 'captions.mjs'), readFileSync(join(cwd, 'previous-captions.mjs'), 'utf8').replace('66px', '92px'));
    } }));
    const resized = await complete(await start('motion-shot', { ...data, instruction: '放大字幕', versionN: edited.n, lockCaptions: false }));
    const bigger = captionMask(resized.video!, mid);
    expect(diff(bigger)).toBeGreaterThan(1000);
    setScene(scene('#21509a'));
    const locked = await complete(await start('motion-shot', { ...data, versionN: resized.n, lockCaptions: true }));
    const kept = captionMask(locked.video!, mid);
    expect(bigger.filter((p, i) => p !== kept[i]).length).toBeLessThan(100);
    // A later draft can have different narration. Switching back must restore v1's.
    stores.works.update(w.id, current => ({ ...current, script: '另一版的旁白。' }));
    expect((await post('current', { versionN: 1 })).status).toBe(200);
    expect(stores.works.get(w.id)!.script).toBe(rewritten);
    expect(stores.works.get(w.id)!.comments).toEqual([note]);
    expect(stores.works.get(w.id)!.currentVersion).toBe(1);
    expect(readFileSync(draft.video!).equals(bytes)).toBe(true);
    const boundary = Math.round(draft.edit.segments[0].src.end * 30);
    const plan = { kind: 'shots', shots: [3], instruction: '只在选区改成蓝色',
      selections: ['range:' + (boundary - 12) + ':' + (boundary + 12), 'region:2:0:0:500:500'] };
    const input = { versionN: 1, plan };
    const path = 'local-preview/' + await start('local-preview', input);
    const job = await waitForJob(path.split('/')[1]);
    if (job.status !== 'done') throw new Error(job.error);
    expect(stores.works.get(w.id)!.currentVersion).toBe(1);
    const response = await fetch(srv.url + '/api/works/' + w.id + '/' + path, { headers });
    expect(response.status).toBe(200);
    const content = Buffer.from(await response.arrayBuffer());
    expect((await post(path + '/apply', {})).status).toBe(200);
    expect((await post(path + '/apply', {})).status).toBe(404);
    const result = stores.works.get(w.id)!.versions.at(-1)!;
    expect(readFileSync(result.video!).equals(content)).toBe(true);
    expect(result.changedSegmentIds).toEqual(['one', 'middle']);
    expect(stream(result.video!).equals(stream(draft.video!))).toBe(true);
    expect(timestamps(result.video!)).toEqual(timestamps(draft.video!));
    for (const offset of [-18, -6, 6, 18]) {
      const t = (boundary + offset) / 30;
      const a = stream(result.video!, t), b = stream(draft.video!, t);
      const diff = (x: number) => Math.abs(a[108 * 25 + x] - b[108 * 25 + x]);
      expect(diff(20) > 5).toBe(Math.abs(offset) < 12);
      expect(diff(85) > 5).toBe(offset === 6);
    }
  } finally { srv.stop(); }
}, 180000);
