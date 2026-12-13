import { afterEach, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { database } from '../server/db';
import { startTriggers } from '../server/triggers';
import { emit } from '../server/events';
import { frameMention } from '../server/reviewMentions';
import { deleteProject } from '../server/library';
import { saveMaterialFile, saveMaterialText } from '../server/materials';
import { compareFilm } from '../server/media/compare';
import { home } from '../server/paths';
import { startFilm } from '../server/production/agentFilm';
import { waitForJob } from '../server/production/jobs';
import { interject } from '../server/production/live';
import { listProjectReplies, replyInProjectChat } from '../server/projectChat';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import type { Version } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

beforeEach(() => freshHome());
afterEach(() => setAgentOverride(null));
const project = () => createProject({ name: '开发手记', type: 'general' }).id;
const note = (projectId: string, text: string) => saveMaterialText({ projectId, text, kind: 'note', capturedAt: new Date().toISOString(), clientId: crypto.randomUUID() }).material.id;

test('receipt rollback never runs a worker and retry returns the committed job', async () => {
  const id = project();
  let runs = 0;
  setAgentOverride(fakeAgent({ answer: () => JSON.stringify({ action:'start', reply:'开始' }), act({cwd}) {
    runs++; writeFileSync(join(cwd, 'out/reply.txt'), '收到');
  }}));
  const send = (batchId: string) => replyInProjectChat(id, { text: '开始', batchId });
  // 第一条消息只产生提议；确认那一刻才建任务，回执写失败要连着任务和作品一起回滚。
  await replyInProjectChat(id, { text: '开工', batchId: 'round4' });
  database().run("CREATE TRIGGER fault BEFORE INSERT ON chat_receipts BEGIN SELECT RAISE(ABORT,'fault');END");
  await expect(send('round4-go')).rejects.toThrow('fault');
  database().run('DROP TRIGGER fault');
  for (const j of stores.jobs.active()) await waitForJob(j.id);
  expect([runs, stores.works.all().length, database().query('select * from jobs').all().length]).toEqual([0,0,0]);
  const a = await send('round4-go');
  await waitForJob(a.jobId!);
  expect((await send('round4-go')).jobId).toBe(a.jobId);
  expect(runs).toBe(1);
});

test('deleted project cannot regain cached groups or chat during async organization', async () => {
  const id = project();
  note(id, '私有');
  let count = 0;
  const agent = fakeAgent({ answer() {
    if (++count === 1) return JSON.stringify({ action: 'organize', reply: '整理' });
    deleteProject(id);
    return '{"days":[]}';
  }});
  await expect(replyInProjectChat(id,{text:'整理', agent})).rejects.toThrow('已删除');
  expect(database().query('SELECT * FROM material_groups').all()).toEqual([]);
  expect(listProjectReplies(id)).toEqual([]);
});

test('current material keeps its ending while older unrelated notes stay bounded', async () => {
  const id = project(), agent = fakeAgent({answer: () => '好'});
  note(id,'A'.repeat(800)+'旧尾');
  const doc = await saveMaterialFile({projectId:id, kind:'note', filename:'review.txt', bytes:new TextEncoder().encode('C'.repeat(900)+'文档结论'), capturedAt:'',clientId:'doc'});
  await replyInProjectChat(id,{agent, text:'帮我核对文档结论', materialIds:[note(id,'B'.repeat(800)+'新尾'),doc.material.id]});
  expect(agent.prompts[0]).toContain('文档结论');
  expect(agent.prompts[0]).toContain('新尾');
  expect(agent.prompts[0]).not.toContain('旧尾');
});

const motion = test.skipIf(!process.env.TEST_MOTION);
const video = (file: string, vf = 'null') => runCommand(['ffmpeg','-v','error','-f','lavfi','-i','color=black:s=360x240:r=30:d=2',
  '-vf','drawbox=x=34:y=25:w=4:h=10:t=1:c=white,' + vf,'-c:v','libx264','-crf','0',file],home(),10000);

motion('two boundary pixels turn 0 into 8; added final frame and incompatible geometry are distinguished', async () => {
  const src = join(home(),'original.mp4');
  await video(src);
  const segments = [0,1].map(start => ({ id:String(start),src:{start,end:start+1},caption:'',overlays:[],by:{agent:'manual' as const}}));
  const base: Version = { n:1, parent:null, createdAt:'',note:'',by:{agent:'manual'},video:src,edit:{segments},changedSegmentIds:[] };
  const check = async (filter:string, tail=0) => {
    const file = join(home(),crypto.randomUUID()+'.mp4');
    await video(file,filter);
    const next = structuredClone(segments);
    next[1].src.end += tail;
    return compareFilm(base,file,next,[frameMention(1100)],new AbortController().signal);
  };
  const stroke = await check("drawbox=x=35:y=29:w=2:h=1:c=white:t=fill:enable='lt(t,1)',drawbox=w=24:h=24:c=red:t=fill:enable='gte(t,1)'");
  expect(stroke.outsideSegmentIds).toEqual(['0']);
  const tail = await check('tpad=stop=1:stop_mode=clone',1/30);
  expect(tail.frameChecked).toBe(true);
  expect(tail.changedSegmentIds).toEqual(['1']);
  const unknown = await check('scale=180:120');
  expect(unknown.changedSegmentIds).toEqual([]);
  expect(unknown.uncheckedSegmentIds).toEqual(['0','1']);
},30000);

test('all four live file kinds roll back on mailbox failure and summary follows the interjection', async () => {
  const projectId = project();
  const ids: string[] = [];
  for (const kind of ['photo','video','voice','note'] as const) {
    const { material } = await saveMaterialFile({ projectId, filename: kind+'.bin', bytes:new Uint8Array([1]),
      capturedAt:'', clientId:kind, kind });
    ids.push(material.id);
  }
  const ready = Promise.withResolvers<string>(), finish = Promise.withResolvers<void>();
  setAgentOverride(fakeAgent({async act({cwd}) {
    ready.resolve(cwd);
    await finish.promise;
    writeFileSync(join(cwd,'.studio/seen'),'1');
    writeFileSync(join(cwd,'out/reply.txt'),'首轮总结');
  }}));
  const job = startFilm(projectId, '创作', []);
  const cwd = await ready.promise;
  const mailbox = join(cwd,'.studio/inbox.json'), files = join(cwd,'materials');
  try {
    rmSync(mailbox);
    mkdirSync(mailbox);
    expect(() => interject(job.id,'不要留文件',ids)).toThrow();
    expect(readdirSync(files)).toEqual(['index.json']);
    expect(JSON.parse(readFileSync(join(files,'index.json'),'utf8'))).toEqual([]);
    rmSync(mailbox,{recursive:true});
    writeFileSync(join(cwd,'.studio/events'),JSON.stringify({question:'要补充什么？'})+'\n');
    interject(job.id,'',ids);
    const inbox = readFileSync(mailbox,'utf8');
    for (const id of ids) expect(inbox).toContain(id+'.bin');
    expect(JSON.parse(readFileSync(join(files,'index.json'),'utf8')).map((m:{kind:string})=>m.kind)).toEqual(['photo','video','voice','document']);
  } finally { finish.resolve(); await waitForJob(job.id); }
  const turns = stores.works.conversation(job.workId!);
  expect(turns.map(t=>t.reply)).toEqual(['收到，开始做。','','首轮总结']);
  expect(turns[1].question).toBe('要补充什么？');
  expect(turns[1].materialIds).toEqual(ids);
});

motion('broken optional copy never discards a movie or its shot dialogue', async () => {
  setAgentOverride(fakeAgent({async act({cwd}) {
    await video(join(cwd,'out/video.mp4'));
    writeFileSync(join(cwd,'out/shots.json'),JSON.stringify([{start:0,end:2,description:'窗边',narration:'你好',subtitle:'早'}]));
    writeFileSync(join(cwd,'out/publish.json'),'{');
  }}));
  const job = startFilm(project(), '一段话', []);
  expect((await waitForJob(job.id)).error).toBeUndefined();
  const version = stores.works.get(job.workId!)!.versions[0];
  expect(version.publish).toBeUndefined();
  expect(version.edit.segments[0]).toMatchObject({caption:'窗边', narration:'你好', subtitle:'早'});
});

test('a voice batch loads one model at a time without repeating material events', async () => {
  const projectId = project();
  const order: string[] = [];
  const done = Promise.withResolvers<void>();
  let active = 0, max = 0;
  const stop = startTriggers({ async transcribe(id) {
    order.push(id);
    max = Math.max(max, ++active);
    await Bun.sleep(8);
    emit({ type: 'material', id });
    active--;
    if (order.length === 3) done.resolve();
  }});
  try {
    const ids: string[] = [];
    for (const clientId of ['a','b','c']) {
      ids.push((await saveMaterialFile({projectId, filename: clientId+'.wav', bytes: new Uint8Array([1]),
        kind:'voice',capturedAt:'',clientId})).material.id);
    }
    await done.promise;
    expect(max).toBe(1);
    expect(order).toEqual(ids);
  } finally { stop(); }
});
