import { afterEach, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { CodexAdapter } from '../server/agents/codex';
import { runCommand, setAgentOverride } from '../server/agents/registry';
import { saveMaterialFile, saveMaterialText } from '../server/materials';
import { compareFilm } from '../server/media/compare';
import { setRecognizerForTest, waitForSpeech } from '../server/media/speech';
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
const project = () => createProject({ name:'验收', type:'general' }).id;
const note = (projectId: string, text: string) => saveMaterialText({
  kind:'note', projectId, text, clientId:crypto.randomUUID(), capturedAt:new Date().toISOString(),
}).material.id;
// 动效用例需要真实样片：用 SHIZHEN_SAMPLES 指向本地目录，没有就跳过
const sampleDir = process.env.SHIZHEN_SAMPLES ?? join(import.meta.dir, '../fixtures/samples');
const sample = (name: string) => join(sampleDir, name + '.mp4');

test('8 long notes bypass argv; failed CLI starts retain the original batch and retry separately', async () => {
  const id = project();
  const materialIds = Array.from({length:8}, (_, i) => note(id,'长'.repeat(47995)+'结论'+i));
  const batchId = 'large-retry';
  await expect(replyInProjectChat(id, { text:'帮我读完笔记', materialIds, batchId, agent:new CodexAdapter(['not-a-studio-binary']) })).rejects.toThrow('重试');
  const failed = listProjectReplies(id)[0];
  expect(failed.status).toBe('failed');
  expect((await replyInProjectChat(id, { materialIds, batchId })).id).toBe(failed.id);
  const agent = new CodexAdapter(['bun','-e',`
    const input = process.argv.at(-1);
    const prompt = await Bun.file(input.match(/studio-input-.*?\.txt/)[0]).text();
    const text = [input.length < 400, prompt.includes("结论7"), prompt.includes("结论0")].join(",");
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
  `, '--']);
  const reply = await replyInProjectChat(id, { text:'帮我读完笔记', materialIds,batchId: batchId + '-retry',agent });
  expect(reply.text).toBe('true,true,true');
  expect((await replyInProjectChat(id,{materialIds,batchId: batchId + '-retry',agent})).id).toBe(reply.id);
});

test('recent works retain referenced conclusions, unrelated context advertises truncation', async () => {
  const id = project();
  const material = note(id, '文'.repeat(2000)+'这里是结论');
  setAgentOverride(fakeAgent({act({cwd}) { writeFileSync(join(cwd,'out/reply.txt'),'已读'); }}));
  await waitForJob(startFilm(id,'看笔记',[material]).id);
  for(let i=0;i<31;i++) note(id, '字'.repeat(650)+'无关尾部');
  const agent = fakeAgent({answer: () => '好'});
  await replyInProjectChat(id,{text:'上段数据来源？',agent});
  expect(agent.prompts[0]).toContain('这里是结论');
  expect(agent.prompts[0]).toContain('已截取');
  expect(agent.prompts[0]).not.toContain('无关尾部');
});

test('interrupt stops only the current round, retains corrected voice and note, deduplicates offline delivery', async () => {
  const id = project(), ready = Promise.withResolvers<void>();
  const voice = (await saveMaterialFile({projectId:id,kind:'voice',filename:'take.wav',bytes:new Uint8Array([1]),capturedAt:'',clientId:'v'})).material;
  stores.materials.update(voice.id, m => ({...m,text:'已校正转写'}));
  const memo = note(id,'旧随记');
  let count = 0, index = '', prompt = '';
  setAgentOverride(fakeAgent({async act(o) {
    if (++count === 1) {
      ready.resolve();
      await new Promise<void>((_,reject)=>o.signal!.addEventListener('abort',()=>reject(Error('stop'))));
    }
    index = readFileSync(join(o.cwd,'materials/index.json'),'utf8');
    expect(readFileSync(join(o.cwd, JSON.parse(index)[0].file),'utf8')).toBe('校正随记');
    prompt = o.prompt;
    writeFileSync(join(o.cwd,'.studio/seen'),'1');
    writeFileSync(join(o.cwd,'out/reply.txt'),'已换好');
  }}));
  const job = startFilm(id,'制作',[memo]);
  await ready.promise;
  stores.materials.update(memo, m => ({...m,text:'校正随记'}));
  for(let i=0;i<2;i++) interject(job.id,'先看这些',[voice.id,memo],{batchId:'phone',interrupt:true});
  expect((await waitForJob(job.id)).status).toBe('done');
  expect(count).toBe(2);
  expect(prompt).toContain('先看这些');
  expect(JSON.parse(index)).toMatchObject([{text:'校正随记'},{transcript:'已校正转写',text:'已校正转写'}]);
  const turns = stores.works.conversation(job.workId!);
  expect(turns.map(t=>t.reply)).toEqual(['收到，开始做。','','已换好']);
  expect(turns[1].message).toBe('先看这些');
});

const motion = test.skipIf(!process.env.TEST_MOTION || !existsSync(sampleDir));
const segments = [0,1].map(start => ({id:String(start),src:{start,end:start+1},caption:'',overlays:[],by:{agent:'manual' as const}}));
const base = (video:string): Version => ({video,edit:{segments},changedSegmentIds:[],n:1,parent:null,createdAt:'',note:'',by:{agent:'manual'}});

motion('the finished movie drives the speech track, not assistant metadata', async () => {
  setRecognizerForTest(async path => {
    expect(path.endsWith('.mp4')).toBe(true);
    return [{start:.1,end:.4,text:'五元'},{start:1.3,end:1.7,text:'售完'}];
  });
  setAgentOverride(fakeAgent({async act({cwd}) {
    await runCommand(['ffmpeg','-v','error','-i',sample('diary'),'-t','2','-c','copy','out/video.mp4'],cwd,10000);
    writeFileSync(join(cwd,'out/shots.json'),JSON.stringify(segments.map(s=>({...s.src,description:'价格',narration:'十元',subtitle:'10'}))));
  }}));
  const job = startFilm(project(),'成片',[]);
  expect((await waitForJob(job.id)).error).toBeUndefined();
  await waitForSpeech(stores.works.version(job.workId!,1)!.video!);
  expect(stores.works.version(job.workId!,1)?.edit.segments.map(s=>s.speech)).toEqual(['五元','售完']);
},20000);

motion('outside a region in the same shot: upper-left digit despite lower-right selection; full frame masks it', async () => {
  const shots = [0,2,4].map(t=>({...segments[0],id:String(t),src:{start:t,end:t+2}}));
  const check = (box:number[]) => compareFilm({...base(sample('price')),edit:{segments:shots}},sample('digit'),shots,
    [{kind:'region',id:'test',name:'右下',detail:'',at:31/30,box}],new AbortController().signal);
  const result = await check([750,750,200,200]);
  expect(result.outsideBoxSegmentIds).toEqual(['0']);
  expect(result.outsideSegmentIds).toEqual(['0']);
  expect((await check([0,0,1000,1000])).outsideSegmentIds).toEqual([]);
},60000);

motion('medium gray two pixel stroke survives; removing just the tail never marks shot one', async () => {
  const make = async (name:string,len:number,extra='') => {
    const file=join(home(),name+'.mp4');
    await runCommand(['ffmpeg','-v','error','-f','lavfi','-i','color=c=0x181818:s=360x240:r=30:d='+len,
      '-vf','drawbox=x=34:y=25:w=4:h=10:t=1:c=0x707070'+extra,'-c:v','libx264','-crf','0',file],home(),10000);
    return file;
  };
  const v = base(await make('base',2));
  const changed = await make('changed',2,",drawbox=x=35:y=29:w=2:h=1:c=0x707070:t=fill:enable='lt(t,1)'");
  const ref = [{kind:'frame' as const,id:'ref',at:1.3,name:'第二段',detail:''}];
  expect((await compareFilm(v,changed,segments,ref,new AbortController().signal)).outsideSegmentIds).toEqual(['0']);
  const tail = await compareFilm(v,await make('short',1),segments.slice(0,1),ref,new AbortController().signal);
  expect(tail).toMatchObject({changedSegmentIds:[],outsideSegmentIds:[],removedSegments:1,missingTailSeconds:1});
},20000);
