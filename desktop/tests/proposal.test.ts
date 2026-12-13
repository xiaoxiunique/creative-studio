import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { saveMaterialFile } from '../server/materials';
import { waitForJob } from '../server/production/jobs';
import { replyInProjectChat } from '../server/projectChat';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0 }); });
afterEach(() => { server.stop(); setAgentOverride(null); });
const api = (path: string, method = 'GET', data?: object) => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: data && JSON.stringify(data),
});
let seq = 0;
const video = (projectId: string) => saveMaterialFile({
  bytes: new Uint8Array([1, 2, 3]), filename: 'clip' + ++seq + '.mp4', kind: 'video',
  projectId, capturedAt: new Date().toISOString(), clientId: crypto.randomUUID(),
}).then(r => r.material);

const acting = () => fakeAgent({
  answer: () => JSON.stringify({ action: 'start', brief: '用这条做简单口播', reply: '要做吗？' }),
  act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '完成'); },
});

test('聊天里的制作请求先变成提议，点开始才建作品', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  const m = await video(p.id);
  setAgentOverride(fakeAgent({
    answer: () => JSON.stringify({ action: 'start', brief: '用这条做简单口播', materialIds: [m.id], reply: '要做吗？' }),
    act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '完成'); },
  }));
  const reply = await replyInProjectChat(p.id, { text: '简单口播' });
  expect(reply.brief).toBe('用这条做简单口播');
  expect(reply.materialIds).toEqual([m.id]);
  expect(reply.jobId).toBeUndefined();
  expect(stores.works.all()).toHaveLength(0);

  const job = await (await api('projects/' + p.id + '/brief', 'POST',
    { brief: reply.brief, materialIds: reply.materialIds, proposalId: reply.id })).json();
  expect(job.workId).toBeTruthy();
  const replies = await (await api('projects/' + p.id + '/replies')).json();
  expect(replies.at(-1).workId).toBe(job.workId);
  await waitForJob(job.id);
  expect(stores.works.all()).toHaveLength(1);
});

test('开工后不再确认旧提议', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  let brief = '旧提议';
  setAgentOverride(fakeAgent({
    answer: () => JSON.stringify({ action: 'start', brief, reply: '要做吗？' }),
    act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '完成'); },
  }));
  const proposal = await replyInProjectChat(p.id, { text: '做个口播' });
  const job = await (await api('projects/' + p.id + '/brief', 'POST',
    { proposalId: proposal.id, brief: proposal.brief })).json();
  await waitForJob(job.id);

  brief = '新想法';
  const reply = await replyInProjectChat(p.id, { text: '好' });
  if (reply.jobId) await waitForJob(reply.jobId);
  expect(stores.works.all()).toHaveLength(1);
  expect(reply.brief).toBe('新想法');
  expect(reply.jobId).toBeUndefined();
});

test('同一提议复用任务', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  setAgentOverride(acting());
  const proposal = await replyInProjectChat(p.id, { text: '做个口播' });
  const start = async () => (await api('projects/' + p.id + '/brief', 'POST',
    { proposalId: proposal.id, brief: proposal.brief })).json();
  const [mac, phone] = await Promise.all([start(), start()]);
  await Promise.all([waitForJob(mac.id), waitForJob(phone.id)]);
  expect(mac.id).toBeTruthy();
  expect(phone.id).toBe(mac.id);
  expect(stores.works.all()).toHaveLength(1);
});

test('明确回复「开始」才开工，带了新附件就是新的提议', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  const a = await video(p.id);
  setAgentOverride(acting());
  const first = await replyInProjectChat(p.id, { text: '简单口播', materialIds: [a.id], batchId: '1' });
  expect(first.materialIds).toEqual([a.id]);

  const b = await video(p.id);
  const second = await replyInProjectChat(p.id, { text: '开始', materialIds: [b.id], batchId: '2' });
  expect(second.jobId).toBeUndefined();
  expect(second.brief).toBe('用这条做简单口播');
  expect(stores.works.all()).toHaveLength(0);

  const third = await replyInProjectChat(p.id, { text: '开始', batchId: '3' });
  expect(third.jobId).toBeTruthy();
  await waitForJob(third.jobId!);
  const retry = await (await api('projects/' + p.id + '/brief', 'POST',
    { proposalId: second.id, brief: second.brief, materialIds: second.materialIds })).json();
  await waitForJob(retry.id);
  expect(retry.id).toBe(third.jobId);
  const next = await replyInProjectChat(p.id, { text: '好', batchId: '4' });
  expect(next.jobId).toBeUndefined();
  expect(stores.works.all()).toHaveLength(1);
});

test('视频素材也能写说明，助手在上下文里看得到', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  const m = await video(p.id);
  const patched = await api('materials/' + m.id, 'PATCH', { text: '简单口播，坐在镜头前讲' });
  expect(patched.status).toBe(200);
  const agent = fakeAgent({ answer: () => JSON.stringify({ action: 'reply', reply: '知道了' }) });
  setAgentOverride(agent);
  await replyInProjectChat(p.id, { text: '这条素材适合怎么用？' });
  expect(agent.prompts.at(-1)).toContain('简单口播，坐在镜头前讲');
});

test('助手写出的口播文案跟着回复一起存下来', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  setAgentOverride(fakeAgent({
    answer: () => JSON.stringify({ action: 'reply', reply: '文案在下面', script: '  大家好，今天讲一个很小的改动。  ' }),
  }));
  const reply = await replyInProjectChat(p.id, { text: '帮我写一段口播' });
  expect(reply.script).toBe('大家好，今天讲一个很小的改动。');
  const saved = await (await api('projects/' + p.id + '/replies')).json();
  expect(saved.at(-1).script).toBe(reply.script);
});

test('文案字段类型不对时按无效答复处理', async () => {
  const p = createProject({ name: '口播', type: 'general' });
  setAgentOverride(fakeAgent({ answer: () => JSON.stringify({ action: 'reply', reply: '好', script: 42 }) }));
  await expect(replyInProjectChat(p.id, { text: '写段文案' })).rejects.toThrow('有效答复');
});
