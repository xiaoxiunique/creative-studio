import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeAgent, freshHome } from './helpers';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { voiceDefaults } from '../server/production/voices';
import { filmOptions } from '../server/filmFormat';
import { saveMaterialFile } from '../server/materials';

let srv: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); srv = startServer({ port: 0, hostname: '127.0.0.1' }); });
afterEach(() => { srv.stop(); setAgentOverride(null); });
const post = (path: string, data: object) => fetch(srv.url + '/api/' + path, { method: 'POST',
  headers: { Authorization: 'Bearer ' + srv.token }, body: JSON.stringify(data) });

async function begin() {
  const project = createProject({ name: '创作测试', type: 'personal-ip' });
  setAgentOverride(fakeAgent({ answer: () => JSON.stringify({ title: '晴天', script: '快要天亮了。' }) }));
  const task = await (await post('projects/' + project.id + '/brief', { brief: '制作日出短片', chat: true })).json();
  const job = await waitForJob(task.id);
  return stores.works.get(job.resultWorkId!)!;
}

test('a brief keeps only explicitly selected reference images in selection order for automatic creation', async () => {
  const p = createProject({ name: '创作测试', type: 'personal-ip' });
  const photo = async (clientId: string, projectId = p.id) => (await saveMaterialFile({
    bytes: new Uint8Array([1]), filename: clientId + '.png', kind: 'screenshot',
    projectId, capturedAt: new Date().toISOString(), clientId,
  })).material.id;
  const first = await photo('first'), second = await photo('second');
  await photo('not-selected');
  const path = 'projects/' + p.id + '/brief';
  const input = { brief: '对比两张截图', chat: true, images: [second, first] };
  setAgentOverride(fakeAgent({ answer: () => '{"title":"对比","script":"看看变化。"}' }));
  const task = await (await post(path, input)).json();
  const job = await waitForJob(task.id);
  const w = stores.works.get(job.resultWorkId!)!;
  expect(stores.topics.get(w.topicId!)!.materialIds).toEqual(input.images);
  expect((await post(path, { ...input, images: [await photo('foreign', 'other')] })).status).toBe(400);
});

test('new conversation keeps the brief, revised script and explicit choices; uses configured voice with offline Tingting available', async () => {
  const w = await begin();
  expect(w.creation?.brief).toBe('制作日出短片');
  expect(w.creation?.options).toEqual({ ratio: '9:16', music: true, voice: voiceDefaults().defaultVoice, direction: '' });
  expect(filmOptions({ voice: 'paid' }).voice).toBe(voiceDefaults().defaultVoice);
  expect(filmOptions({ voice: 'mac' }).voice).toBe('mac');
  expect(filmOptions({ voice: 'xiaoxiao' }, filmOptions({ voice: 'mac' })).voice).toBe('xiaoxiao');
  setAgentOverride(fakeAgent({ answer: () => JSON.stringify({ reply: '已换开头', script: '天亮了。', options: { music: false } }) }));
  const result = await post('works/' + w.id + '/creation-chat', {
    message: '开头更直接，不要配乐', options: { ...w.creation!.options, ratio: '1:1' },
  });
  expect(result.status).toBe(200);
  const current = stores.works.get(w.id)!;
  expect(current.creation?.turns).toEqual([{ message: '开头更直接，不要配乐', reply: '已换开头' }]);
  expect(current.creation?.options).toMatchObject({ music: false, ratio: '1:1' });
  expect(current.script).toBe('天亮了。');
  expect(current.versions).toHaveLength(0);
  stores.works.appendVersion(w.id, { n: 1, parent: null, createdAt: '', video: null, by: { agent: 'manual' },
    edit: { segments: [] }, note: '', changedSegmentIds: [] });
  expect((await post('works/' + w.id + '/chat', { versionN: 1, message: '开场呢？' })).status).toBe(200);
  const thread = await (await fetch(srv.url + '/api/works/' + w.id + '/conversation',
    { headers: { Authorization: 'Bearer ' + srv.token } })).json();
  expect(thread.brief).toBe('制作日出短片');
  expect(thread.turns).toMatchObject([{ message: '开头更直接，不要配乐' }, { versionN: 1, message: '开场呢？' }]);
  expect(stores.works.get(w.id)?.creation?.turns).toEqual(current.creation!.turns);
});

test.skipIf(!process.env.TEST_MOTION)('landscape, silent, no music → repair and preview → actual output and retained creation chat', async () => {
  const w = await begin();
  const path = 'works/' + w.id + '/motion';
  const input = { ratio: '16:9', music: false, voice: 'none', direction: '', images: [] };
  expect((await post(path, { ...input, ratio: 'bogus' })).status).toBe(400);
  let film = '';
  setAgentOverride(fakeAgent({ act({ cwd, prompt, allowCommands }) {
    expect(allowCommands).toBe(true);
    if (film) {
      expect(cwd).toBe(film);
      expect(prompt).toContain('只修复 shared');
      writeFileSync(join(cwd, 'shared/sky.mjs'), `export function frame(c,t) {
        c.fillStyle='#255690';c.fillRect(0,0,1920,1080);
        c.fillStyle='orange';c.beginPath();c.arc(960,590-t*120,200,0,6.29);c.fill();
      }`);
      const preview = Bun.spawnSync(['bun', '../../../tools/film.mjs', 'preview', 'all'], { cwd });
      expect(preview.exitCode, preview.stderr.toString()).toBe(0);
      return;
    }
    film = cwd;
    expect(readFileSync(join(cwd, 'brief.md'), 'utf8')).toContain('不使用背景音乐');
    expect(readFileSync(join(cwd, 'project.mjs'), 'utf8')).toContain('"W":1920,"H":1080');
    expect(readFileSync(join(cwd, 'brief.md'), 'utf8')).toContain('1920×1080');
    writeFileSync(join(cwd, 'storyboard.json'), JSON.stringify([{ id: 'sky', visual: '日出', caption: w.script, seconds: 2 }]));
    writeFileSync(join(cwd, 'shared/sky.mjs'), 'export function frame(){ throw Error("repair me"); }');
    writeFileSync(join(cwd, 'shared/captions.mjs'), 'export function caption(c){ c.fillStyle="white";c.fillRect(360,890,1200,36); }');
    writeFileSync(join(cwd, 'shared/music.mjs'), 'throw Error("disabled music should not load");');
  } }));
  const task = await (await post(path, input)).json();
  const job = await waitForJob(task.id);
  if (job.status !== 'done') throw Error(job.error);
  const current = stores.works.get(w.id)!;
  expect(job.log).toContain('制作 · 关键帧生成失败，正在修正画面代码');
  expect(current.creation!.options).toMatchObject({ ratio: '16:9', music: false, voice: 'none' });
  const v = current.versions[0];
  expect(v.motion).toMatchObject({ ratio: '16:9', music: false, voice: 'none' });
  const probe = Bun.spawnSync(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0', v.video!]);
  expect(probe.stdout.toString().trim()).toBe('1920,1080');
  setAgentOverride(fakeAgent({ answer: prompt => {
    expect(prompt).toContain('制作日出短片');
    return '{"reply":"好的"}';
  } }));
  expect((await post('works/' + w.id + '/chat', { versionN: 1, message: '还记得我想拍什么吗？' })).status).toBe(200);
}, 90000);
