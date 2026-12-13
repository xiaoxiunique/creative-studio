import { beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { fakeAgent, freshHome } from './helpers';
import { home } from '../server/paths';
import { runCommand } from '../server/agents/run';
import { compareFilm } from '../server/media/compare';
import type { Version } from '../server/types';
import { extractSpeech, inSpeechQueue } from '../server/media/transcribe';
import { assignSpeech, setRecognizerForTest, waitForSpeech } from '../server/media/speech';
import { frameTimes } from '../server/media/render';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { startFilm } from '../server/production/agentFilm';
import { waitForJob } from '../server/production/jobs';
import { canInterject } from '../server/production/live';
import { replyInProjectChat } from '../server/projectChat';
import { setAgentOverride } from '../server/agents/registry';
import { copyFileSync, writeFileSync } from 'node:fs';

beforeEach(() => freshHome());
const motion = test.skipIf(!process.env.TEST_MOTION);
const signal = new AbortController().signal;
const movie = async (name:string, filter:string, audio:string) => {
  const path = join(home(),name+'.mp4');
  await runCommand(['ffmpeg','-v','error','-f','lavfi','-i','color=black:s=160x120:r=25:d=2',
    '-f','lavfi','-i',audio,'-vf',filter,'-c:v','libx264','-crf','0','-c:a','alac',path],home(),10000);
  return path;
};
motion('range checks frames and audio windows outside the selected part of the same shot', async () => {
  const silence = 'anullsrc=r=24000:d=2';
  const by = {agent:'manual' as const};
  const segments = [{id:'one',src:{start:0,end:2},by,caption:'',overlays:[]}];
  const base:Version = {by,video:await movie('base','null',silence),edit:{segments},n:1,parent:null,createdAt:'',note:'',changedSegmentIds:[]};
  const check = async (at:number, sound:boolean) => {
    const span = 'between(t,'+at+','+(at+.2)+')';
    const path = await movie('edit'+at+sound,sound?'null':"negate=enable='"+span+"'",
      sound?"sine=r=24000:d=2,volume=0:enable='not("+span+")'":silence);
    return (await compareFilm(base,path,segments,[{id:'r',kind:'range',at:0,end:.3,name:'',detail:''}],signal)).outsideSegmentIds;
  };
  for (const audio of [false,true]) {
    expect(await check(.6,audio)).toEqual(['one']);
    expect(await check(.04,audio)).toEqual([]);
  }
},20000);


test('cancel queued recognition immediately and skip it when the model is free', async () => {
  const hold = Promise.withResolvers<void>();
  const first = inSpeechQueue(() => hold.promise);
  const controller = new AbortController();
  let ran = false;
  const second = inSpeechQueue(async () => { ran = true; },controller.signal);
  controller.abort(Error('stop'));
  try { await expect(second).rejects.toThrow('stop'); }
  finally { hold.resolve(); }
  await first;
  await inSpeechQueue(async () => {});
  expect(ran).toBe(false);
});

motion('a 1.2s late audio stream keeps its leading silence and lands in shot two', async () => {
  const path = join(home(),'late.mp4'), wav = join(home(),'late.wav');
  await runCommand(['ffmpeg','-v','error','-f','lavfi','-i','color=black:s=160x120:r=25:d=2',
    '-itsoffset','1.2','-f','lavfi','-i','sine=d=0.6','-c:v','libx264','-c:a','aac',path],home(),10000);
  await extractSpeech(path,wav);
  const bytes = await Bun.file(wav).arrayBuffer();
  const view = new DataView(bytes);
  const data = Buffer.from(bytes).indexOf('data') + 8;
  let i = data;
  while (i+1 < view.byteLength && Math.abs(view.getInt16(i,true)) < 300) i+=2;
  const start = (i-data)/32000;
  expect(start).toBeCloseTo(1.2,1);
  const shots = [0,1].map(start=>({id:String(start),src:{start,end:start+1},caption:'',overlays:[],by:{agent:'manual' as const}}));
  assignSpeech(shots,[{text:'声音',start,end:start+.2}]);
  expect(shots).toMatchObject([{speech:''},{speech:'声音'}]);
  expect((await frameTimes(path)).slice(0,4)).toEqual([0,.04,.08,.12]);
},15000);

motion('mailbox closes before delivery; delayed speech updates the published version and project chat', async () => {
  const project = createProject({name:'手记',type:'general'});
  const started = Promise.withResolvers<void>(), hold = Promise.withResolvers<void>();
  const path = await movie('ready','null','sine=r=24000:d=2');
  let taskId = '';
  setRecognizerForTest(async () => {
    started.resolve();
    await hold.promise;
    return [{start:1.5,end:1.8,text:'三百二十万'}];
  });
  setAgentOverride(fakeAgent({async act({cwd}) {
    await Bun.sleep(1);
    expect(canInterject(taskId)).toBe(true);
    copyFileSync(path,join(cwd,'out/video.mp4'));
    writeFileSync(join(cwd,'out/shots.json'),JSON.stringify([0,1].map(start=>({start,end:start+1,description:'价格',narration:'三百万'}))));
  }}));
  const job = startFilm(project.id,'试拍',[]);
  taskId = job.id;
  try {
    await started.promise;
    expect(canInterject(job.id)).toBe(false);
    expect(stores.jobs.get(job.id)?.status).toBe('done');
    const version = stores.works.version(job.workId!,1)!;
    expect(version.edit.segments[1].speechPending).toBe(true);
    hold.resolve();
    await waitForSpeech(version.video!);
    const agent = fakeAgent({answer:()=> '核对'});
    await replyInProjectChat(project.id,{text:'第二段说的是什么？',agent});
    expect(agent.prompts[0]).toContain('"number":2,"caption":"价格","speech":"三百二十万"');
    expect(agent.prompts[0]).toContain('"unverified":{"narration":"三百万"');
  } finally {
    hold.resolve();
    setAgentOverride(null);
    await waitForJob(job.id);
  }
},15000);
