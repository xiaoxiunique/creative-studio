import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAgentOverride } from '../server/agents/registry';
import { closeDatabase, database } from '../server/db';
import { startServer } from '../server/http/app';
import { saveMaterialFile, saveMaterialText } from '../server/materials';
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
  method, headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify(data),
});
async function request(path: string, data?: object) {
  const response = await api(path, data);
  expect(response.status).toBe(200);
  return response.json();
}
const create = () => request(base + '/conversations', {});
const list = () => request(base + '/conversations');
const replies = (id: string) => request(base + '/replies?conversationId=' + id);
const chat = (conversationId: string, text: string, materialIds: string[] = []) =>
  request(base + '/chat', { conversationId, text, materialIds, batchId: crypto.randomUUID() }).then(completedReply);

test('对话直达按 ID 找所属项目，包括默认、空对话和路人模式，删除后返回 404', async () => {
  const path = (id: string) => 'conversations/' + id + '/replies';
  const space = (await request('spaces')).find((p: { inspiration?: object }) => p.inspiration);
  expect(await request(path(space.id))).toEqual({ projectId: space.id, replies: [] });
  const { id } = await create();
  expect(await list()).toEqual([]);
  expect(await request(path(id))).toEqual({ projectId, replies: [] });
  const note = saveMaterialText({ projectId, text: '潮声', kind: 'note', capturedAt: '', clientId: '1' }).material;
  const reply = await chat(id, '', [note.id]);
  expect(await request(path(id))).toEqual({ projectId, replies: [reply] });
  expect(await request(path(projectId))).toEqual({ projectId, replies: [] });
  expect((await api(path('missing'))).status).toBe(404);
  const res = await fetch(server.url + '/api/' + base, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + server.token },
  });
  expect(res.ok).toBe(true);
  expect((await api(path(id))).status).toBe(404);
  expect((await api(path(projectId))).status).toBe(404);
});

test('消息预留横图和竖视频的比例，不改变手机回执和保存的原文', async () => {
  const file = async (name: string, kind: 'photo' | 'video', source: string) => {
    const path = join(process.env.SHIZHEN_HOME!, name);
    const result = Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', source, '-t', '1', path]);
    expect(result.exitCode).toBe(0);
    return (await saveMaterialFile({ bytes: readFileSync(path), filename: name, kind,
      projectId, clientId: name, capturedAt: '' })).material.id;
  };
  const photo = await file('image.png', 'photo', 'color=size=64x32:rate=1');
  const film = await file('video.mp4', 'video', 'color=size=60x90:rate=10');
  const message = { conversationId: projectId, batchId: 'batch', materialIds: [photo, film] };
  const phone = await request(base + '/chat', message);
  expect(phone.media).toBeUndefined();
  const desktop = await request(base + '/chat?media', message);
  expect(desktop.media).toEqual({ [photo]: { width: 64, height: 32 }, [film]: { width: 60, height: 90, duration: 1 } });
  expect((await request('conversations/' + projectId + '/replies')).replies).toEqual([desktop]);
  expect(await request(base + '/replies?media')).toEqual([desktop]);
  expect(await replies(projectId)).toEqual([phone]);
});

test('想法只共享标题和项目素材，不串消息、提议或作品对话', async () => {
  const a = await create();
  const agent = fakeAgent({ answer: () => '{"action":"start","brief":"独有提议","reply":"独有回复"}' });
  setAgentOverride(agent);
  const m = saveMaterialText({ projectId, text: '潮水', kind: 'note', capturedAt: '', clientId: '1' }).material;
  const proposal = await chat(a.id, '帮我做一条拍摄日出的视频', [m.id]);
  const b = await create();
  await chat(a.id, '独有消息？');
  expect(agent.prompts.at(-1)).toContain('独有回复');
  await chat(b.id, '开始', [m.id]);
  expect(agent.prompts.at(-1)).toContain('拍摄日出');
  expect(agent.prompts.at(-1)).toContain('潮水');
  expect(agent.prompts.at(-1)).not.toContain('独有');
  expect(await replies(b.id)).toHaveLength(1);
  expect(await replies(a.id)).toHaveLength(2);
  expect(await request(base + '/replies')).toEqual([]);
  expect((await api(base + '/brief', { conversationId: b.id, proposalId: proposal.id, brief: proposal.brief })).ok).toBe(false);
  const other = createProject({ name: '另一个项目', type: 'general' });
  expect((await api('projects/' + other.id + '/chat', { conversationId: a.id, text: '越界' })).ok).toBe(false);
  expect(stores.works.all()).toHaveLength(0);
});

for (const method of ['按钮', '开始']) test(method + '确认后留卡，作品消息直达制作助手，批注进入同一对话', async () => {
  const a = await create();
  const staged: string[] = [];
  setAgentOverride(fakeAgent({
    answer: () => '{"action":"start","brief":"潮汐短片","reply":"开工吗？"}',
    act({ cwd }) {
      staged.push(readFileSync(join(cwd, 'request.json'), 'utf8'));
      writeFileSync(join(cwd, 'out/reply.txt'), '作品私有回复');
    },
  }));
  const m = saveMaterialText({ projectId, text: '浪花', kind: 'note', capturedAt: '', clientId: '2' }).material;
  const proposal = await chat(a.id, '做个视频记录海浪', [m.id]);
  const button = () => request(base + '/brief', { conversationId: a.id, proposalId: proposal.id,
    brief: proposal.brief, materialIds: [m.id] });
  if (method === '按钮') await button();
  else await chat(a.id, '开始');
  const card = (await replies(a.id)).at(-1);
  expect(card.proposalId).toBe(proposal.id);
  expect((await button()).id).toBe(card.jobId);
  await waitForJob(card.jobId);
  const workId = card.workId, path = 'works/' + workId;
  expect((await list()).filter((c: {workId?: string}) => c.workId === workId)).toHaveLength(1);
  expect((await request(path + '/conversation')).turns[0]).toMatchObject({ message: '潮汐短片', materialIds: [m.id] });
  const send = () => request(path + '/chat', { message: '后半段留白', batchId: 'offline' });
  const job = await send();
  await waitForJob(job.id);
  expect((await send()).id).toBe(job.id);
  expect(staged).toHaveLength(2);
  for (const word of ['后半段留白', '作品私有回复', '记录海浪', m.id]) expect(staged[1]).toContain(word);
  const agent = fakeAgent({ answer: () => '好' });
  setAgentOverride(agent);
  await chat((await create()).id, '另聊？');
  expect(agent.prompts[0]).not.toContain('作品私有回复');
  stores.works.appendVersion(workId, { n: 1, parent: null, createdAt: new Date().toISOString(), video: null,
    edit: { segments: [] }, by: { agent: 'claude' }, note: '初版', changedSegmentIds: [] });
  const note = await request(path + '/comments', { versionN: 1, atSec: 0, text: '开场再短一点' });
  expect((await request(path + '/conversation')).comments).toEqual([note]);
});

test('v8 旧库升级两次：默认对话、回执、已确认和待确认提议及作品原始轮次完整', async () => {
  const db = database();
  // 还原第 8 步的表结构，其余生产表（含约束和索引）沿用真实结构。
  db.exec(`DROP TABLE IF EXISTS idea_conversations;
    DROP TABLE project_replies;
    CREATE TABLE project_replies(seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)));
    CREATE INDEX project_replies_project ON project_replies(project_id, seq);
    DELETE FROM migrations WHERE version>8;`);
  const createdAt = new Date().toISOString(), workId = 'wrk_old';
  stores.works.put({ id: workId, projectId, title: '旧片', script: '旧要求', topicId: null, takeFile: null,
    transcript: null, currentVersion: null, versions: [], comments: [], createdAt });
  db.run('INSERT INTO conversation_turns(work_id,data) VALUES (?,?)',
    [workId, JSON.stringify({ message: '旧消息', reply: '旧答复', steps: ['预览'] })]);
  const turns = stores.works.conversation(workId);
  const old = [{ id: 'a', userText: '旧想法', brief: '方案', batchId: 'sent' },
    { id: 'b', proposalId: 'a', workId, jobId: 'job_old' }, { id: 'c', brief: '待确认' }]
    .map(r => ({ ...r, projectId, createdAt, text: '回复' }));
  for (const row of old) db.run('INSERT INTO project_replies(project_id,data) VALUES (?,?)', [projectId, JSON.stringify(row)]);
  db.run('INSERT INTO chat_receipts VALUES (?,?,?,?)', [projectId, 'sent', 'a', createdAt]);
  for (let i = 0; i < 2; i++) {
    closeDatabase();
    const threads = await list();
    // 作品从开工回执找回来源对话，不再单列成一条。
    expect(threads).toHaveLength(1);
    const idea = threads[0];
    expect(idea).toMatchObject({ id: projectId, workId, title: '旧想法' });
    const merged = await request('conversations/' + idea.id + '/replies');
    expect(merged.projectId).toBe(projectId);
    expect(merged.replies.slice(0, 3)).toEqual([old[0], { ...old[1], entry: 'receipt' }, old[2]]);
    expect(merged.replies.at(-1)).toMatchObject({ workId, entry: 'turn', text: '旧答复' });
    expect((merged.replies.at(-1) as { userText?: string }).userText).toBeUndefined();
    expect(await replies(idea.id)).toEqual(old);
    expect(await request(base + '/replies')).toEqual(old);
    expect(await request(base + '/chat', { batchId: 'sent', text: '重发' })).toEqual(old[0]);
    expect(database().query('SELECT * FROM chat_receipts').all()).toHaveLength(1);
    expect(stores.works.get(workId)?.conversationId).toBe(projectId);
    expect(stores.works.conversation(workId)).toEqual(turns);
    expect((await request('works/' + workId + '/conversation')).turns).toEqual(turns.map(({ steps, ...t }) => t));
  }
});

test('纯素材和随记安静收下；普通陈述有自然回复且不误提议，明确制作才提议并找回今天早些时候的记录', async () => {
  const m = saveMaterialText({ projectId, text: '潮声', kind: 'note', capturedAt: '', clientId: '3' }).material;
  const agent = fakeAgent({ answer: () => '{"action":"start","reply":"要不要做视频？","brief":"抢跑"}' });
  setAgentOverride(agent);
  const note = (text: string, materialIds: string[] = []) => chat(projectId, text, materialIds);
  const media = await note('', [m.id]);
  expect(agent.prompts).toHaveLength(0);
  expect(media.text).toBe('');
  expect(media.brief).toBeUndefined();
  expect(media.jobId).toBeUndefined();
  const thought = await note('今天看见三只白鹭，特别开心。');
  expect(thought.text).toBeTruthy();
  expect(thought.text).not.toContain('要不要做视频');
  expect(thought.brief).toBeUndefined();
  expect(thought.jobId).toBeUndefined();
  expect(stores.works.all()).toHaveLength(0);
  expect(stores.jobs.all()).toHaveLength(0);
  for (let i = 0; i < 17; i++) expect((await note('随记 ' + i)).text).toBe('');
  const ask = fakeAgent({ answer: () => '{"action":"reply","reply":"逆光更好。"}' });
  setAgentOverride(ask);
  expect((await note('应该怎么拍？')).text).toBe('逆光更好。');
  setAgentOverride(agent);
  const proposal = await note('把今天这些做成一条');
  expect(proposal.brief).toBeTruthy();
  expect(proposal.materialIds).toContain(m.id);
  expect(agent.prompts.at(-1)).toContain('三只白鹭');
  expect(stores.jobs.all()).toHaveLength(0);
});

test('提到拍摄、写作或制作视频不等于发出要求；提问和请求写稿不会误开工', async () => {
  const idea = await create();
  const agent = fakeAgent({ answer: () => '{"action":"start","reply":"要不要做视频？","brief":"做视频"}' });
  setAgentOverride(agent);
  for (const text of ['拍了一段晚霞', '今天写了两段笔记', '我还不想做视频', '帮我写一段视频口播稿']) {
    const result = await chat(idea.id, text);
    expect(result.text).toBeTruthy();
    expect(result.text).not.toContain('要不要做视频');
    expect(result.brief).toBeUndefined();
  }
  const memo = await chat(idea.id, '随记：明天再制作视频');
  expect(memo.text).toBe('');
  expect(memo.brief).toBeUndefined();
  expect(stores.jobs.all()).toHaveLength(0);
  const answer = fakeAgent({ answer: () => '{"action":"reply","reply":"可以先写下开头。"}' });
  setAgentOverride(answer);
  expect((await chat(idea.id, '怎样安排节奏')).text).toBe('可以先写下开头。');
});

test('记录之后明确要求剪辑：不重复展示旧附件，交接只带选中的随记和提议', async () => {
  const c = await create();
  const m = saveMaterialText({ projectId, text: '海鸟', kind: 'note', capturedAt: '', clientId: '4' }).material;
  let handoff = '';
  setAgentOverride(fakeAgent({
    answer: () => '{"action":"start","brief":"按海鸟飞过的顺序剪","reply":"确认这个节奏？"}',
    act({ cwd }) {
      handoff = readFileSync(join(cwd, 'request.json'), 'utf8');
      writeFileSync(join(cwd, 'out/reply.txt'), '收到');
    },
  }));
  await chat(c.id, '潮汐退去，三只鸟飞过。', [m.id]);
  const proposal = await chat(c.id, '刚才拍了这组镜头，请帮我剪成一条视频');
  expect(proposal.materialIds).toEqual([m.id]);
  expect(proposal.attachmentIds).toEqual([]);
  const card = await chat(c.id, '开始');
  await waitForJob(card.jobId!);
  expect(handoff).toContain('三只鸟飞过');
  expect(handoff).toContain(m.id);
});

test('长口播稿、制作要求、插话、继续制作都保留全文，制作助手不设定时器', async () => {
  const script = '正文'.repeat(3000) + '结尾😀';
  const timeouts: (number | undefined)[] = [];
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  setAgentOverride(fakeAgent({
    answer: () => JSON.stringify({ action: 'reply', reply: '文案', script }),
    async act({ cwd, timeoutMs }) {
      timeouts.push(timeoutMs);
      ready.resolve();
      await release.promise;
      writeFileSync(join(cwd, 'out/reply.txt'), '收到');
    },
  }));
  const r = await chat(projectId, '帮我写稿：' + script);
  expect(r.script === script).toBe(true);
  expect(r.userText?.endsWith(script)).toBe(true);
  const job = await request(base + '/brief', { brief: script });
  await ready.promise;
  try {
    await request('jobs/' + job.id + '/message', { message: '插话' + script, workId: job.workId });
  } finally {
    release.resolve();
    await waitForJob(job.id);
  }
  const path = 'works/' + job.workId + '/chat';
  const next = await request(path, { message: '修改' + script });
  await waitForJob(next.id);
  expect(timeouts.length).toBeGreaterThanOrEqual(2);
  expect(timeouts.every(ms => ms === 0)).toBe(true);
  const messages = stores.works.conversation(job.workId).map(t => t.message);
  expect([script, '插话' + script, '修改' + script].every(m => messages.includes(m))).toBe(true);
  expect((await api(path, { message: '  ' })).status).toBe(400);
  expect((await api(base + '/brief', { brief: '' })).status).toBe(400);
  expect((await api(base + '/chat', { text: ' ' })).status).toBe(400);
});

test('客套空话替换为有内容的回应，正常回复原样保留', async () => {
  const idea = await create();
  setAgentOverride(fakeAgent({ answer: () => '{"action":"reply","reply":"已记录，要不要做成视频？"}' }));
  const replaced = await chat(idea.id, '今天回家的路上听见了蝉鸣。');
  expect(replaced.text).toBeTruthy();
  expect(replaced.text).not.toContain('已记录');
  expect(replaced.text).not.toContain('要不要做成视频');
  setAgentOverride(fakeAgent({ answer: () => '{"action":"reply","reply":"雨后，蝉声绕过街角。"}' }));
  expect((await chat(idea.id, '将上句扩成一句有画面感的旁白')).text).toContain('街角');
});

test('作品标题不取制作要求，旧版按版本提取助手的剪辑决定，聊天不回传工具步骤', async () => {
  const brief = '使用刚才上传的录像，调整声音，剪掉多余的停顿';
  setAgentOverride(fakeAgent({ act({ cwd }) { writeFileSync(join(cwd, 'out/reply.txt'), '好的'); } }));
  const job = await request(base + '/brief', { brief });
  await waitForJob(job.id);
  const id = job.workId;
  const by = { agent: 'claude' } as const;
  for (const n of [1, 2]) stores.works.appendVersion(id, { n, parent: n === 1 ? null : 1, createdAt: '', video: null,
    edit: { segments: [{ id: 's', src: { start: 0, end: 40 }, caption: '', by, overlays: [] }] }, by, note: brief, changedSegmentIds: [] });
  stores.works.addTurn(id, { versionN: 1, message: brief, reply: '已完成。\n- 0:12 接顺了开头的两句话\n处理音画\n全片音量调高，保留语速和音色。',
    steps: ['正在操作作品文件', '读取媒体信息', '我会剪掉开头。', '0:28 缩短了两秒停顿', '你：剪掉结尾'] });
  stores.works.addTurn(id, { versionN: 2, message: '剪掉开头', reply: '已完成', steps: ['处理音画'] });
  stores.works.addTurn(id, { discussion: true, versionN: 2, message: '', reply: '保留原声还是换掉？' });
  const [film] = await request('works');
  expect(film.versions[0].editNotes).toEqual([{ at: 12, text: '接顺了开头的两句话' },
    { text: '全片音量调高，保留语速和音色' }, { at: 28, text: '缩短了两秒停顿' }]);
  expect(film.versions[1].editNotes).toBeUndefined();
  const chat = await request('works/' + id + '/conversation');
  expect(JSON.stringify(chat)).not.toMatch(/steps|处理音画|正在操作作品文件|读取媒体信息/);
  expect((await list()).find((c: { id: string }) => c.id === id).title).toBe(film.title);
});

test('新对话不堆空会话：已有空对话就复用，列表不显示空对话', async () => {
  setAgentOverride(fakeAgent({ answer: () => '{"action":"silent"}' }));
  const first = await create();
  expect((await create()).id).toBe(first.id);
  expect((await list()).map((c: { id: string }) => c.id)).not.toContain(first.id);
  await chat(first.id, '傍晚的海边，风停了');
  expect((await list()).map((c: { id: string }) => c.id)).toContain(first.id);
  const second = await create();
  expect(second.id).not.toBe(first.id);
  expect((await create()).id).toBe(second.id);
});

test('只发了一段语音的对话，标题写「1 段语音」，不用文件名也不用助手的理解', async () => {
  const { material } = await saveMaterialFile({
    bytes: new Uint8Array([1, 2, 3]), filename: 'FBF5264B-214C-4E36-A256-ED56B1350A2A.m4a', kind: 'voice',
    projectId, capturedAt: new Date().toISOString(), clientId: crypto.randomUUID(),
  });
  stores.materials.put({ ...material, understanding: '一段关于熊猫血家庭的录音' });
  const a = await create();
  await chat(a.id, '', [material.id]);
  const title = (await list()).find((c: { id: string }) => c.id === a.id).title;
  expect(title).toBe('1 段语音');
});

test('删除对话：只删消息和对话，素材留下；默认对话删了等于清空', async () => {
  const agent = fakeAgent({ answer: () => '{"action":"reply","reply":"好"}' });
  setAgentOverride(agent);
  const m = saveMaterialText({ projectId, text: '潮水', kind: 'note', capturedAt: '', clientId: 'del' }).material;
  const a = await create();
  await chat(a.id, '聊聊海', [m.id]);
  await chat(projectId, '默认对话里也说一句');
  for (const id of [a.id, projectId]) expect((await api('conversations/' + id, undefined, 'DELETE')).status).toBe(200);
  expect((await list()).filter((c: { workId?: string }) => !c.workId)).toEqual([]);
  expect(stores.materials.get(m.id)).toBeTruthy();
  expect((await api('conversations/cnv_missing', undefined, 'DELETE')).status).toBe(404);
});

test('规则先于模型：纯附件与随记安静，what up 必回复，对安静回合可强制回复', async () => {
  const { classifyReplyMode, isSelfNote, normalizeDecision } = await import('../server/projectChat');
  // 1. 纯函数边界
  expect(classifyReplyMode('')).toBe('silent-media');
  expect(classifyReplyMode('https://example.com/clip')).toBe('silent-media');
  expect(classifyReplyMode('what up')).toBe('reply');
  expect(classifyReplyMode('随记：明天拍日出')).toBe('silent-note');
  expect(classifyReplyMode('备忘：带麦克风和三脚架')).toBe('silent-note');
  expect(classifyReplyMode('记一下，片尾声音再轻一点')).toBe('silent-note');
  expect(classifyReplyMode('- 海边全景\n- 浪花特写\n- 日落背影')).toBe('silent-note');
  expect(isSelfNote('备忘录怎么导出？')).toBe(false);
  expect(normalizeDecision('what up', { action: 'silent', reply: '' }, false).action).toBe('reply');
  expect(normalizeDecision('what up', { action: 'reply', reply: '收到' }, false).reply).not.toBe('收到');

  // 2. 端到端流程：纯附件安静、what up 回复、随记安静并存为随记素材
  const conv = await create();
  const photo = saveMaterialText({ projectId, text: '海面照片', kind: 'note', capturedAt: '', clientId: 'p1' }).material;
  const agent = fakeAgent({
    answer: prompt => {
      if (prompt.includes('what up')) return '{"action":"reply","reply":"在呢，今天想拍点什么？"}';
      return '{"action":"reply","reply":"这张海面很有层次感，可以做 15 秒慢节奏开场。"}';
    },
  });
  setAgentOverride(agent);

  const silentPhoto = await chat(conv.id, '', [photo.id]);
  expect(silentPhoto.text).toBe('');
  expect(agent.prompts).toHaveLength(0);

  const greeting = await chat(conv.id, 'what up');
  expect(greeting.text).toBe('在呢，今天想拍点什么？');
  expect(agent.prompts).toHaveLength(1);

  const beforeNotes = stores.materials.forProject(projectId).length;
  const memo = await chat(conv.id, '随记：明天早上六点拍海边日出');
  expect(memo.text).toBe('');
  expect(agent.prompts).toHaveLength(1); // 规则先于模型，未调模型
  expect(stores.materials.forProject(projectId).length).toBe(beforeNotes + 1);
  const savedMemo = stores.materials.get(memo.materialIds![0]);
  expect(savedMemo).toMatchObject({ kind: 'note', text: '随记：明天早上六点拍海边日出' });

  // 3. 猜错能补救：对安静收下的纯附件回合调用 POST /api/replies/:id/answer 强制回复
  const started = await request('replies/' + silentPhoto.id + '/answer', { tzOffset: 480 });
  const answered = await completedReply(started);
  expect(answered.id).toBe(silentPhoto.id);
  expect(answered.text).toBe('这张海面很有层次感，可以做 15 秒慢节奏开场。');
  expect((answered.revision ?? 0)).toBeGreaterThan(0);
  // 原地更新同一条消息，不额外新增条数
  const all = await replies(conv.id);
  expect(all).toHaveLength(3);
  expect(all[0].id).toBe(silentPhoto.id);
  expect(all[0].text).toBe('这张海面很有层次感，可以做 15 秒慢节奏开场。');
});

test('对话标题去掉开头的文件路径', async () => {
  setAgentOverride(fakeAgent({ answer: () => '{"action":"reply","reply":"好"}' }));
  const a = await create();
  await chat(a.id, '/Users/not/projects/demo 根据我本地的工作目录整理口播');
  expect((await list()).find((c: { id: string }) => c.id === a.id).title).toBe('根据我本地的工作目录整理口播');
});
