import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { closeDatabase } from '../server/db';
import { startServer } from '../server/http/app';
import { materialPath, saveMaterialFile, saveMaterialText } from '../server/materials';
import { workDir } from '../server/paths';
import { waitForJob } from '../server/production/jobs';
import { stageMaterials } from '../server/production/agentFilm';
import { listProjectReplies, replyInProjectChat } from '../server/projectChat';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { resumeMaterials, startTriggers } from '../server/triggers';
import type { MaterialStage } from '../server/types';
import { fakeAgent, freshHome } from './helpers';

let projectId: string, stop: () => void;
let srv: ReturnType<typeof startServer>;
const fields = () => ({ projectId, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() });
const note = (text: string) => saveMaterialText({ ...fields(), kind: 'note', text }).material;
const file = async (kind: 'photo' | 'screenshot' | 'video' | 'voice') =>
  (await saveMaterialFile({ ...fields(), kind, filename: kind + '.bin', bytes: new Uint8Array([1]) })).material;
async function patch(id: string, body: object) {
  const r = await fetch(srv.url + '/api/materials/' + id, { method: 'PATCH',
    headers: { Authorization: 'Bearer ' + srv.token }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
  return r.json();
}
async function until(id: string, stage: MaterialStage) {
  for (let i = 0; i < 200 && stores.materials.get(id)?.stage !== stage; i++) await Bun.sleep(5);
  const m = stores.materials.get(id)!;
  expect(m.stage).toBe(stage);
  return m;
}

beforeEach(() => {
  freshHome();
  srv = startServer({ port: 0 });
  projectId = createProject({ name: '海边', type: 'general' }).id;
  setAgentOverride(fakeAgent({ answer: () => '{"understanding":"潮汐，可作开头"}' }));
});
afterEach(() => { stop?.(); srv.stop(); setAgentOverride(null); });

const visual = {
  scan: async () => ({ frames: [{ time: 2, text: '白鹭', labels: ['bird'] }] }),
  frames: async () => ['frame.jpg'],
};

test('六类素材从待理解串行完成，图像、原声时间、Vision、网页进入助手，没有聊天回复', async () => {
  let active = 0, peak = 0, images = 0;
  const agent = fakeAgent({
    async act(o) {
      images += o.images?.length ?? 0;
      peak = Math.max(peak, ++active);
      await Bun.sleep(5);
      active--;
    },
    answer: () => '{"understanding":"白鹭起飞，开场"}',
  });
  setAgentOverride(agent);
  const items = [note('简短随记'), note('原始观点'.repeat(100)),
    saveMaterialText({ ...fields(), kind: 'link', text: 'https://example.test/article' }).material,
    await file('voice'), await file('photo'), await file('screenshot'), await file('video')];
  expect(items.every(m => m.stage === 'pending')).toBe(true);
  stop = startTriggers({ ...visual, readLink: async () => ({ text: '文章正文' }),
    transcribe: async () => '语音转写', videoSpeech: async () => [{ start: 1.5, end: 2, text: '原声' }] });
  resumeMaterials();
  for (const item of items) expect((await until(item.id, 'ready')).understanding).toBeTruthy();
  expect(peak).toBe(1);
  expect(images).toBe(3);
  expect(stores.materials.get(items[3].id)?.text).toBe('语音转写');
  for (const word of ['文章正文', '语音转写', '白鹭', 'bird', '1.5', '原声', '原始观点'])
    expect(agent.prompts.join(' ')).toContain(word);
  expect(listProjectReplies(projectId)).toEqual([]);
});

test('链接失败保留原因，重启不循环，用户重试才重读', async () => {
  let count = 0;
  stop = startTriggers({ readLink: async () => {
    if (!count++) throw Error('账号登录已失效');
    return { text: '潮汐表' };
  } });
  const m = saveMaterialText({ ...fields(), kind: 'link', text: 'https://example.test' }).material;
  expect((await until(m.id, 'failed')).understandingError).toContain('账号登录已失效');
  resumeMaterials();
  await Bun.sleep(10);
  expect(count).toBe(1);
  expect((await patch(m.id, { retry: true })).stage).toBe('pending');
  expect((await until(m.id, 'ready')).understandingError).toBeUndefined();
  expect(count).toBe(2);
});

test('旧识别完成与中断项重启续跑，迟到的助手不覆盖人工理解，说明或文件变化才重算', async () => {
  const old = note('旧数据');
  stores.materials.put({ ...old, stage: 'ready' });
  const photo = await file('photo');
  stores.materials.put({ ...photo, stage: 'working' });
  const gate = Promise.withResolvers<void>();
  const agent = fakeAgent({ act: () => gate.promise, answer: () => '{"understanding":"自动结果"}' });
  setAgentOverride(agent);
  closeDatabase();
  stop = startTriggers(visual);
  resumeMaterials();
  expect((await until(old.id, 'ready')).understanding).toBe('旧数据');
  await until(photo.id, 'working');
  await patch(photo.id, { understanding: '手动标记' });
  gate.resolve();
  await Bun.sleep(20);
  await patch(photo.id, { filename: '改名' });
  resumeMaterials();
  expect((await until(photo.id, 'ready')).understanding).toBe('手动标记');
  expect(agent.prompts.length).toBe(1);
  await patch(photo.id, { text: '新的说明' });
  expect((await until(photo.id, 'ready')).understanding).toBe('自动结果');
  expect(agent.prompts.at(-1)).toContain('新的说明');
  writeFileSync(materialPath(photo), 'replacement');
  resumeMaterials();
  await until(photo.id, 'ready');
  expect(agent.prompts.length).toBe(3);
});

test('跨过最近 30 条，今天的理解进入项目对话与作品索引，原文只留在精剪文件', async () => {
  const m = note('不应泄漏的原文');
  await patch(m.id, { understanding: '潮汐变慢' });
  for (let i = 0; i < 32; i++) note('其他');
  const agent = fakeAgent({ answer: () => JSON.stringify({ action: 'start', reply: '拍海岸？', brief: '海岸', materialIds: [m.id] }) });
  const r = await replyInProjectChat(projectId, { text: '把今天这些做成一条', agent });
  expect(r.materialIds).toContain(m.id);
  await stageMaterials(workDir('wrk_index'), projectId, [m.id]);
  const index = readFileSync(join(workDir('wrk_index'), 'materials/index.json'), 'utf8');
  for (const context of [agent.prompts[0], index]) {
    expect(context).toContain('潮汐变慢');
    expect(context).not.toContain(m.text!);
  }
  expect(readFileSync(join(workDir('wrk_index'), 'materials', m.id + '.txt'), 'utf8')).toBe(m.text!);
});

test('直接粘贴分享链接静默入库，离线重发不重复', async () => {
  const input = { text: 'https://xhslink.com/a/test', batchId: 'phone' };
  const r = await replyInProjectChat(projectId, input);
  expect(r.text).toBe('');
  expect((await replyInProjectChat(projectId, input)).id).toBe(r.id);
  expect(stores.materials.all().map(m => m.kind)).toEqual(['link']);
});

test('概括失败后保留语音转写，重试不重新加载模型，录音替换才重新转写', async () => {
  let calls = 0;
  stop = startTriggers({ transcribe: async () => '第' + ++calls + '次录音' });
  setAgentOverride(fakeAgent({ answer: () => '{"error":"助手暂不可用"}' }));
  const voice = await file('voice');
  const failed = await until(voice.id, 'failed');
  expect(failed.text).toBe('第1次录音');
  const agent = fakeAgent({ answer: () => '{"understanding":"海边录音"}' });
  setAgentOverride(agent);
  await patch(voice.id, { retry: true });
  await until(voice.id, 'ready');
  expect(calls).toBe(1);
  writeFileSync(materialPath(voice), '第二份录音');
  resumeMaterials();
  expect((await until(voice.id, 'ready')).text).toBe('第2次录音');
  expect(agent.prompts.at(-1)).toContain('第2次录音');
});

test('正在理解时说明被改，旧结果丢弃，新说明只跑一次', async () => {
  const gate = Promise.withResolvers<void>();
  const agent = fakeAgent({ act: () => gate.promise,
    answer: prompt => JSON.stringify({ understanding: prompt.includes('新说明') ? '按新说明' : '旧结果' }) });
  setAgentOverride(agent);
  stop = startTriggers(visual);
  const m = await file('photo');
  await until(m.id, 'working');
  await patch(m.id, { text: '新说明' });
  await patch(m.id, { text: '新说明' });
  gate.resolve();
  expect((await until(m.id, 'ready')).understanding).toBe('按新说明');
  expect(agent.prompts.length).toBe(2);
});

test('分享链接校订后，项目提议和作品助手都只用最新理解，不把原链接带回历史', async () => {
  const raw = 'https://example.test/old-link';
  const receipt = await replyInProjectChat(projectId, { text: raw });
  const id = receipt.materialIds![0];
  await patch(id, { understanding: '先涨潮' });
  const proposal = fakeAgent({ answer: () => '{"action":"start","brief":"海边","reply":"确认吗？"}' });
  await replyInProjectChat(projectId, { text: '把今天这些做成一条', agent: proposal });
  expect(proposal.prompts[0]).toContain('先涨潮');
  expect(proposal.prompts[0]).not.toContain(raw);
  await patch(id, { understanding: '改为退潮' });
  let context = '';
  setAgentOverride(fakeAgent({ act({ cwd }) {
    context = readFileSync(join(cwd, 'request.json'), 'utf8') + readFileSync(join(cwd, 'materials/index.json'), 'utf8');
    writeFileSync(join(cwd, 'out/reply.txt'), '片尾用退潮');
  } }));
  const card = await replyInProjectChat(projectId, { text: '开始' });
  expect((await waitForJob(card.jobId!)).status).toBe('done');
  expect(context).toContain('改为退潮');
  expect(context).not.toContain('先涨潮');
  expect(context).not.toContain(raw);
});

test('历史随记和修改后粘贴的链接也需要读取正文', async () => {
  const old = note('旧的随记');
  stores.materials.put({ ...old, text: 'https://example.test/old', stage: 'ready' });
  const reads: string[] = [];
  stop = startTriggers({ readLink: async text => {
    reads.push(text);
    return { text: '文章正文' };
  } });
  resumeMaterials();
  await until(old.id, 'ready');
  await patch(old.id, { text: 'https://example.test/new' });
  await until(old.id, 'ready');
  expect(reads).toEqual(['https://example.test/old', 'https://example.test/new']);
});
