import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { sayLine } from '../server/production/sayLine';
import { checkBoard, draftFile, pictureReport, sceneProgress, visibleJob } from '../server/production/motion';
import { startServer } from '../server/http/app';
import { onEvent, recoverJobs, waitForJob } from '../server/production/jobs';
import { closeDatabase, database } from '../server/db';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { fakeAgent, freshHome, writeCaptions } from './helpers';

beforeEach(freshHome);
afterEach(() => setAgentOverride(null));

const board = [
  { id: '01-start', caption: '从想法到分镜，', visual: '绘制分镜轨道', seconds: 2 },
  { id: '02-end', caption: '再看到成片。', visual: '分镜组合成画面', seconds: 2 },
];
const script = board.map(x => x.caption).join('');

test('Mac narration retries a stalled line once without reusing partial audio', () => {
  const audio = join(process.env.SHIZHEN_HOME!, 'line.aiff');
  const fake = `
    if [ ! -e "$2.log" ]; then
      echo attempt > "$2.log"
      echo partial > "$2"
      exec sleep 5
    fi
    echo attempt >> "$2.log"
    test ! -e "$2" || exit 2
    echo complete > "$2"`;
  sayLine(['/bin/sh', '-c', fake, 'say'], audio, 500);
  expect(readFileSync(audio, 'utf8')).toBe('complete\n');
  expect(readFileSync(audio + '.log', 'utf8')).toBe('attempt\nattempt\n');
  expect(() => sayLine(['/bin/sh', '-c', 'exec sleep 5', 'say'], audio, 100)).toThrow('超时');
});

test('motion preserves script, rejects duplicate scenes and paths', () => {
  expect(checkBoard(board, script)).toEqual(board);
  expect(() => checkBoard(board, '另一份脚本')).toThrow('不一致');
  expect(() => checkBoard([board[0], board[0]], script)).toThrow('分镜');
  expect(() => checkBoard([{ ...board[0], id: '../bad' }], script)).toThrow('分镜');
});

test('unlocked storyboard accepts rewrites but limits the whole narration to 1–2000 characters', () => {
  const rewritten = [{ ...board[0], caption: '先看成片。' }];
  expect(checkBoard(rewritten)).toEqual(rewritten);
  expect(() => checkBoard([{ ...board[0], caption: '' }])).toThrow('分镜');
  expect(() => checkBoard([{ ...board[0], caption: '  ' }])).toThrow('分镜');
  const full = [{ ...board[0], caption: '字'.repeat(2000) }];
  expect(checkBoard(full)).toEqual(full);
  expect(() => checkBoard([...full, board[1]])).toThrow('2000');
});

test('picture review uses the final timeline, including the opening, and orders issues by time', () => {
  const film = [{ id: 'original_0' }, ...board];
  const qc = { pass: false, empty: [{ at: 7.31, segment: '02-end' }], bursts: [{ at: 3.3, segment: '01-start' }] };
  expect(pictureReport(qc, film)).toBe('画面需复核：第 2 镜 3.3 秒处快切过密、第 3 镜 7.3 秒处空画面');
  expect(pictureReport({ pass: true, empty: [], bursts: [] }, film)).toBe('画面通过');
});

test('progress counts only storyboard scenes with nonempty source, not helper modules', () => {
  const stage = process.env.SHIZHEN_HOME!;
  const dir = join(stage, 'shared');
  mkdirSync(dir);
  const file = join(stage, 'storyboard.json');
  writeFileSync(file, '[');
  expect(sceneProgress(stage, script)).toBeUndefined();
  writeFileSync(file, JSON.stringify(board));
  writeFileSync(join(dir, 'common.mjs'), 'helper');
  writeFileSync(join(dir, '02-end.mjs'), '');
  expect(sceneProgress(stage, script)).toBe('正在设计画面 · 已规划 2 镜');
  writeFileSync(join(dir, '01-start.mjs'), 'one');
  expect(sceneProgress(stage, script)).toBe('正在设计画面 · 已起草 1/2 镜');
  writeFileSync(join(dir, '02-end.mjs'), 'two');
  expect(sceneProgress(stage, script)).toBe('正在整理 2 镜画面');
  expect(sceneProgress(stage, '已修改')).toBeUndefined();
});

test.skipIf(!process.env.TEST_MOTION)('in-repo engine → Mac voice → scene previews → draft → final → QC', async () => {
  const p = createProject({ name: '测试', type: 'personal-ip' });
  const w = stores.works.put({ id: 'wrk_test', projectId: p.id, title: '拾帧', script: '这是最初的分镜参考稿。', topicId: null, takeFile: null,
    currentVersion: null, versions: [], comments: [], createdAt: new Date().toISOString(), transcript: null });
  const request = { voice: 'mac', images: [], direction: '让观众看懂分镜是如何变成成片的' };
  const concept = '让每条分镜成为一段会动的轨道，最后合成连续画面。';
  let runs = 0;
  setAgentOverride(fakeAgent({ answer: () => concept, act({ cwd, allowCommands }) {
    runs++;
    expect(allowCommands).toBe(true);
    expect(cwd.endsWith('/projects/demo/film')).toBe(true);
    expect(existsSync(join(cwd, '../../../AGENTS.md'))).toBe(true);
    expect(existsSync(join(cwd, 'reference'))).toBe(false);
    expect(readFileSync(join(cwd, 'brief.md'), 'utf8')).toContain(request.direction);
    writeCaptions(cwd);
    writeFileSync(join(cwd, 'shared/music.mjs'), `
      export default function({add, gen}, _, scenes) {
        for (const {t0} of Object.values(scenes))
          add(t0, gen(.25, (t,u) => Math.sin(2*Math.PI*440*t)*(1-u)), .1);
      }`);
    writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify(board));
    for (const [i, s] of board.entries()) writeFileSync(join(cwd, 'shared', s.id + '.mjs'), `
      import {useFonts} from '../../../../lib/fonts.mjs';
      const W = 1080, H = 1920;
      useFonts('pingfang');
      export function frame(c,t,dur) {
        c.fillStyle='#151820'; c.fillRect(0,0,W,H);
        c.fillStyle='#ff7345'; c.fillRect(100,600,880*t/dur,14);
        for(let k=0;k<3;k++) {
          c.fillStyle=k===${i}?'#ff7345':'#404554';
          c.fillRect(100+300*k,1110,270,70+Math.sin(t*3+k)*32);
        }
      }`);
    writeFileSync(join(cwd, 'shared/palette.json'), '{}');
    const preview = spawnSync('bun', ['../../../tools/film.mjs', 'preview', 'all'], { cwd });
    expect(preview.status, preview.stderr?.toString()).toBe(0);
    for (const s of board) expect(existsSync(join(cwd, 'prev', s.id + '_sheet.png'))).toBe(true);
    appendFileSync(join(cwd, 'brief.md'), '\n\n## 自检\n看过接触表。');
  } }));
  const srv = startServer({ port: 0, hostname: '127.0.0.1' });
  const headers = { Authorization: 'Bearer ' + srv.token };
  const url = srv.url + '/api/works/' + w.id + '/';
  const post = (path: string, data: object) => fetch(url + path, { headers, method: 'POST', body: JSON.stringify(data) });
  const complete = async (path: string, data: object) => {
    const res = await post(path, data);
    expect(res.status).toBe(200);
    const j = await waitForJob((await res.json()).id);
    if (j.status !== 'done') throw new Error(j.error);
    const lateCancel = await fetch(srv.url + '/api/jobs/' + j.id + '/cancel', { method: 'POST', headers });
    expect(lateCancel.status).toBe(409);
    return stores.works.get(w.id)!.versions.at(-1)!;
  };
  try {
    const catalog = await (await fetch(srv.url + '/api/motion', { headers })).json();
    expect(catalog).not.toHaveProperty('styles');
    expect(catalog.voices.length).toBeGreaterThan(0);
    expect((await post('motion', { ...request, images: ['other'] })).status).toBe(400);
    expect((await post('motion', { ...request, versionN: 7 })).status).toBe(409);
    // Interrupt two different stages inside this throwaway render tree.
    let blocked = '';
    let interruptions = 0;
    let preview: unknown;
    let frame: string | undefined, voice: string | undefined;
    const off = onEvent(event => {
      if (event.type !== 'job' || blocked) return;
      const job = stores.jobs.get(event.id)!;
      const line = job.log.at(-1);
      const file = interruptions === 0 && line === '制作 · 正在逐帧渲染草稿' ? 'lib/build.mjs'
        : interruptions === 1 && line === '制作 · 检查画面、文案和读音' ? 'tools/qc.mjs' : null;
      if (!file) return;
      if (interruptions === 0) {
        preview = visibleJob(job).preview;
        frame = draftFile(job.id, 0, 'frame');
        voice = draftFile(job.id, 0, 'voice');
      }
      interruptions++;
      const row = database().query('SELECT data FROM render_checkpoints WHERE job_id = ?').get(job.id) as { data: string };
      blocked = join(JSON.parse(row.data).root, file);
      renameSync(blocked, blocked + '.paused');
    });
    const started = await (await post('motion', request)).json();
    const jobId = started.id;
    try {
      for (const step of ['render', 'review'] as const) {
        const job = await waitForJob(jobId);
        expect(job.status).toBe('failed');
        expect(job.resumeFrom).toBe(step);
        expect(stores.works.get(w.id)?.versions).toHaveLength(0);
        expect(stores.works.get(w.id)?.script).toBe(w.script);
        renameSync(blocked + '.paused', blocked);
        if (step === 'render') {
          expect(preview).toMatchObject({ concept, shots: board.map(({ visual, caption }) => ({ visual, caption, frame: true, voice: true })) });
          expect(readFileSync(frame!).subarray(1, 4).toString()).toBe('PNG');
          expect(readFileSync(voice!).subarray(0, 4).toString()).toBe('RIFF');
          expect(draftFile(jobId, 0, 'frame')).toBeUndefined();
          expect(stores.jobs.get(jobId)).not.toHaveProperty('preview');
          blocked = '';
          const jobs = async () => (await (await fetch(srv.url + '/api/jobs', { headers })).json()).find((j: { id: string }) => j.id === jobId);
          stores.works.update(w.id, value => ({ ...value, script: '已修改' }));
          expect((await jobs()).resumeFrom).toBeUndefined();
          expect((await post('resume', { jobId })).status).toBe(409);
          stores.works.update(w.id, value => ({ ...value, script: w.script }));
          expect((await jobs()).resumeFrom).toBe('render');
        }
        stores.jobs.update(jobId, j => ({ ...j, status: 'running' }));
        closeDatabase();
        recoverJobs();
        expect((await post('resume', { jobId })).status).toBe(200);
        expect((await post('resume', { jobId })).status).toBe(409);
      }
    } finally { off(); }
    const completed = await waitForJob(jobId);
    if (completed.status !== 'done') throw new Error(completed.error);
    expect((await post('resume', { jobId })).status).toBe(409);
    expect(stores.works.get(w.id)?.versions).toHaveLength(1);
    expect(database().query('SELECT * FROM render_checkpoints').all()).toHaveLength(0);
    const draft = stores.works.get(w.id)!.versions[0];
    expect(draft.motion?.draft).toBe(true);
    expect(draft.motion?.separateCaptions).toBe(true);
    expect(draft.motion).not.toHaveProperty('style');
    expect(draft.motion?.concept).toBe(concept);
    const root = draft.motion!.source;
    expect(stores.works.get(w.id)?.script).toBe(script);
    expect(existsSync(join(root, 'kits/tap-pop/demo.png'))).toBe(true);
    expect(readFileSync(join(root, 'projects/demo/film/brief.md'), 'utf8')).toMatch(/## 自检[\s\S]*## 创意[\s\S]*## 宿主分镜（最终时长）/);
    expect(readFileSync(join(root, 'projects/demo/film/project.mjs'), 'utf8')).toContain('shared/music.mjs');
    expect(draft.edit.segments.map(s => s.caption)).toEqual(board.map(s => s.caption));
    const bytes = readFileSync(draft.video!);
    const cache = srv.url + '/api/cache';
    const clear = (confirmed: boolean) => fetch(cache + '/clear', { method: 'POST', headers, body: JSON.stringify({ confirmed }) });
    expect((await clear(false)).status).toBe(400);
    const film = join(root, 'projects/demo/film');
    symlinkSync(join(film, 'shared'), join(film, '.cache/v999'));
    const size = await (await fetch(cache, { headers })).json();
    expect(size.bytes).toBeGreaterThan(0);
    expect(await (await clear(true)).json()).toEqual(size);
    expect(existsSync(join(film, '.cache/vo'))).toBe(true);
    expect(existsSync(join(film, '.cache/v999'))).toBe(true);
    expect(existsSync(join(film, '.cache/seg'))).toBe(false);
    expect(readFileSync(draft.video!).equals(bytes)).toBe(true);
    expect((await post('publish', {})).status).toBe(409);
    expect((await post('manual', { versionN: draft.n })).status).toBe(409);
    const final = await complete('motion-final', { versionN: draft.n });
    expect(runs).toBe(1);
    expect(final.parent).toBe(draft.n);
    expect(final.video).not.toBe(draft.video);
    expect(readFileSync(draft.video!).equals(bytes)).toBe(true);
    expect(final.motion?.draft).toBe(false);
    expect(final.motion?.separateCaptions).toBe(true);
    expect(final.motion?.concept).toBe(concept);
    expect(final.motion?.passed).toBe(true);
    const media = await fetch(url + 'versions/2/video', { headers: { ...headers, Range: 'bytes=0-99' } });
    expect(media.status).toBe(206);
    expect((await media.arrayBuffer()).byteLength).toBe(100);
    const sample = await post('versions/2/assets/preview', { voice: 'meijia' });
    expect(sample.headers.get('content-type')).toBe('audio/mp4');
    expect((await sample.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    expect(stores.works.get(w.id)!.currentVersion).toBe(2);
    const dubbed = await complete('versions/2/assets/edit', { voice: 'meijia' });
    expect(dubbed.motion?.voice).toBe('meijia');
    expect(dubbed.motion?.source).not.toBe(final.motion?.source);
    expect(dubbed.edit.segments.map(s => s.caption)).toEqual(board.map(s => s.caption));
    expect(dubbed.motion?.draft).toBe(true);
    expect(runs).toBe(1);
    console.log('动效成片', final.video);
  } finally { srv.stop(); }
}, 180000);
