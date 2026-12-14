import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { waitForJob } from '../server/production/jobs';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { completedReply, fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>, projectId: string, base: string;
beforeEach(() => {
  freshHome();
  server = startServer({ port: 0 });
  projectId = createProject({ name: '海边', type: 'general' }).id;
  base = 'projects/' + projectId;
});
afterEach(() => { server.stop(); setAgentOverride(null); });
const api = (path: string, data?: object, method = data ? 'POST' : 'GET') => fetch(server.url + '/api/' + path, {
  method, headers: { Authorization: 'Bearer ' + server.token }, body: data && JSON.stringify(data),
});
async function request(path: string, data?: object, method = data ? 'POST' : 'GET') {
  const response = await api(path, data, method);
  expect(response.status).toBe(200);
  return response.json();
}
async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await Bun.sleep(10);
  }
  throw new Error('等待超时');
}

// 第一次制作先问作者，收到回答再交付一段回复。
function askingAgent() {
  let asked = false;
  return fakeAgent({
    answer: () => '{"action":"start","brief":"海边的午后","reply":"开工吗？"}',
    async act({ cwd }) {
      if (!asked) {
        asked = true;
        appendFileSync(join(cwd, '.studio/events'), JSON.stringify({ question: '窗外的光太暗了吗？' }) + '\n');
        const inbox = join(cwd, '.studio/inbox.json');
        await until(() => readFileSync(inbox, 'utf8').includes('保留原声'));
      }
      writeFileSync(join(cwd, 'out/reply.txt'), '按你说的保留了原声。');
    },
  });
}

test('开工时记住来源对话，制作助手提问在对话里直接回答，删对话保留作品', async () => {
  const agent = askingAgent();
  setAgentOverride(agent);
  const chat = (conversationId: string, text: string) =>
    request(base + '/chat', { conversationId, text, batchId: crypto.randomUUID() }).then(completedReply);
  const proposal = await chat(projectId, '用昨天的海拍一条');
  expect(proposal.brief).toBe('海边的午后');
  const job = await request(base + '/brief', { conversationId: projectId, proposalId: proposal.id, brief: proposal.brief });
  const workId = job.workId as string;
  expect(stores.works.get(workId)?.conversationId).toBe(projectId);
  expect((await request(base + '/conversations')).find((c: { workId?: string }) => c.workId === workId)?.id).toBe(projectId);

  await until(() => stores.jobs.get(job.id)?.log.at(-1)?.startsWith('等你回复：') === true);
  const answer = await chat(projectId, '保留原声');
  expect(answer).toMatchObject({ workId, jobId: job.id, text: '收到，已转给制作助手。' });
  expect(agent.prompts.join('')).not.toContain('保留原声');
  expect((await waitForJob(job.id))?.error).toBeUndefined();

  const timed = await request('conversations/' + projectId + '/replies');
  const items = timed.replies as { id: string; entry?: string; workId?: string; userText?: string }[];
  const receipt = items.findIndex(r => r.entry === 'receipt' && r.workId === workId);
  const turns = items.map((r, i) => r.entry === 'turn' ? i : -1).filter(i => i >= 0);
  expect(items.findIndex(r => r.id === proposal.id)).toBeLessThan(receipt);
  expect(receipt).toBeLessThan(turns[0]);
  expect(turns).toHaveLength(2);
  // 同一句回答不画两个用户气泡：只在回执里出现一次。
  expect(items.filter(r => r.userText === '保留原声')).toHaveLength(1);
  expect(items.some(r => r.userText === '保留原声' && !r.entry)).toBe(true);
  const prose = items.filter(r => r.entry === 'turn') as unknown as
    { question?: string; text: string; userText?: string }[];
  expect(prose[0].question).toBe('窗外的光太暗了吗？');
  expect(prose.at(-1)?.text).toBe('按你说的保留了原声。');
  expect(prose.some(r => r.userText)).toBe(false);
  // 提问必须排在用户回答之前，不出现「先答后问」。
  const questionIdx = items.findIndex(r => r.entry === 'turn' && (r as { question?: string }).question === '窗外的光太暗了吗？');
  const answerIdx = items.findIndex(r => r.userText === '保留原声');
  expect(questionIdx).toBeGreaterThan(receipt);
  expect(questionIdx).toBeLessThan(answerIdx);

  expect((await api('conversations/' + projectId, undefined, 'DELETE')).ok).toBe(true);
  expect(stores.works.get(workId)?.conversationId).toBeNull();
  expect((await api('works/' + workId)).status).toBe(200);
  const threads = await request(base + '/conversations');
  expect(threads.map((c: { id: string }) => c.id)).toEqual([workId]);
  expect(stores.works.conversation(workId).length).toBeGreaterThan(0);
});

test('版本修改说明带上版本号并紧排在版本卡上方，对话短标题去掉悬空标点', async () => {
  const { conversationReplies, listConversations } = await import('../server/conversations');
  const { saveProjectReply } = await import('../server/projectChat');
  const t0 = '2026-12-14T10:00:00.000Z';
  const t1 = '2026-12-14T10:01:00.000Z';
  const t2 = '2026-12-14T10:02:00.000Z';
  const t2After = '2026-12-14T10:02:05.000Z';
  const seg = { id: 's1', caption: '海面', src: { start: 0, end: 3 }, overlays: [], by: { agent: 'codex' as const } };
  const workId = 'wrk_order';
  stores.works.put({
    id: workId, projectId, conversationId: projectId, title: '海边的午后', script: '拍海',
    topicId: null, takeFile: null, transcript: null, currentVersion: 2, comments: [], createdAt: t0,
    versions: [
      { n: 1, parent: null, createdAt: t1, by: { agent: 'codex' }, note: '第一版', changedSegmentIds: [], video: null, edit: { segments: [seg] } },
      { n: 2, parent: 1, createdAt: t2, by: { agent: 'codex' }, note: '开头短一点', changedSegmentIds: ['s1'], video: null, edit: { segments: [seg] } },
    ],
  });
  stores.works.addTurn(workId, { createdAt: t2After, message: '开头短一点', reply: '开头压到 3 秒，直接进海面。', versionN: 2 });
  const r1 = saveProjectReply({
    id: 'rep_1', projectId, conversationId: projectId,
    userText: '帮我把这张海面的照片做成一条 15 秒短片，保留海浪声', text: '好，开始准备。', createdAt: t0,
  });
  const r2 = saveProjectReply({
    id: 'rep_2', projectId, conversationId: projectId,
    userText: '开头短一点', text: '好，我把开头压短。', workId, createdAt: t1,
  });
  const list = listConversations(projectId);
  expect(list[0].title.endsWith('，')).toBe(false);
  const timeline = conversationReplies(projectId, projectId, [r1, r2]);
  const noteIdx = timeline.findIndex(r => r.entry === 'turn' && r.versionN === 2);
  const cardIdx = timeline.findIndex(r => r.entry === 'version' && r.versionN === 2);
  expect(noteIdx).toBeGreaterThan(-1);
  expect(cardIdx).toBe(noteIdx + 1);
  expect(timeline[noteIdx].text).toBe('开头压到 3 秒，直接进海面。');
});

test('无文字只有素材的对话在产生作品后用作品标题替代数量标题', async () => {
  const { createConversation, listConversations } = await import('../server/conversations');
  const { saveProjectReply } = await import('../server/projectChat');
  const now = new Date().toISOString();
  const voiceChat = createConversation(projectId);
  stores.materials.put({ id: 'm_voice', projectId, kind: 'voice', capturedAt: now, createdAt: now });
  stores.materials.put({ id: 'm_photo', projectId, kind: 'photo', capturedAt: now, createdAt: now });
  saveProjectReply({ id: 'r_voice', projectId, conversationId: voiceChat.id, text: '', materialIds: ['m_voice'], createdAt: now });
  const photoChat = createConversation(projectId);
  saveProjectReply({ id: 'r_photo', projectId, conversationId: photoChat.id, text: '', materialIds: ['m_photo'], createdAt: now });
  stores.works.put({
    id: 'wrk_panda', projectId, conversationId: voiceChat.id, title: '我们是熊猫血家庭', script: '记录',
    topicId: null, takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [], createdAt: now,
  });
  const threads = listConversations(projectId);
  expect(threads.find(c => c.id === voiceChat.id)?.title).toBe('我们是熊猫血家庭');
  expect(threads.find(c => c.id === photoChat.id)?.title).toBe('1 张照片');
});
