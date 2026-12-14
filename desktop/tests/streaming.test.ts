import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chatStream, partialReply } from '../server/agents/chatStream';
import { ClaudeAdapter } from '../server/agents/claude';
import { setAgentOverride } from '../server/agents/registry';
import { startServer } from '../server/http/app';
import { listProjectReplies, saveProjectReply } from '../server/projectChat';
import { createProject } from '../server/projects';
import { recoverReplies } from '../server/replyQueue';
import type { ProjectReply } from '../server/types';
import { completedReply, fakeAgent, freshHome } from './helpers';

let server: ReturnType<typeof startServer>, projectId: string;
beforeEach(() => {
  freshHome();
  server = startServer({ port: 0 });
  projectId = createProject({ name: '海边', type: 'general' }).id;
});
afterEach(() => { server.stop(); setAgentOverride(null); });

async function request(path: string, body?: object) {
  const response = await fetch(server.url + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + server.token }, body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}
const send = (text: string, batchId = text): Promise<ProjectReply> =>
  request('projects/' + projectId + '/chat', { text, batchId, conversationId: projectId });
const snapshot = async (): Promise<ProjectReply[]> => (await request('conversations/' + projectId + '/replies')).replies;
const delta = (text: string) => JSON.stringify({ type: 'message_update', delta: { kind: 'text', text } });

async function until(ready: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error('等待回复超时');
    await Bun.sleep(10);
  }
}

async function connect() {
  const ws = new WebSocket(server.url.replace('http', 'ws') + '/ws?token=' + server.token);
  const events: ProjectReply[] = [];
  ws.onmessage = e => {
    const message = JSON.parse(e.data);
    if (message.type === 'reply') events.push(message.reply);
  };
  await new Promise<void>(resolve => { ws.onopen = () => resolve(); });
  return { ws, events };
}

test('先保存整轮、两端同步；断线期间继续，重新连接按快照接上', async () => {
  const a = await connect(), b = await connect();
  const finish = Promise.withResolvers<string>();
  const agent = fakeAgent();
  let push!: (line: string) => void;
  agent.ask = async (_, opts) => { push = opts!.onLog!; return finish.promise; };
  setAgentOverride(agent);
  const receipt = await send('如何拍海？');
  expect(receipt).toMatchObject({ status: 'pending', userText: '如何拍海？', text: '' });
  expect(await snapshot()).toEqual([receipt]);
  push(delta('{"reply":"先拍'));
  await until(() => a.events.at(-1)?.text === '先拍' && b.events.at(-1)?.text === '先拍');
  expect(a.events).toEqual(b.events);
  expect(a.events.at(-1)?.text).toBe('先拍');
  a.ws.close();
  b.ws.close();
  push(delta('浪花'));
  expect((await snapshot())[0].text).toBe('先拍浪花');
  const c = await connect();
  finish.resolve('{"reply":"先拍浪花。","action":"reply"}');
  const final = await completedReply(receipt);
  await Bun.sleep(25);
  expect(c.events.at(-1)).toEqual(final);
  c.ws.close();
  expect(final).toMatchObject({ id: receipt.id, status: 'done', text: '先拍浪花。' });
  expect(await snapshot()).toEqual([final]);
});

test('同一批次只执行一次；下一条只在上一轮结束后读取历史', async () => {
  const gate = Promise.withResolvers<string>();
  const agent = fakeAgent();
  agent.ask = async prompt => {
    agent.prompts.push(prompt);
    return agent.prompts.length === 1 ? gate.promise : '第二答';
  };
  setAgentOverride(agent);
  const [one, duplicate] = await Promise.all([send('第一问'), send('第一问')]);
  const two = await send('第二问');
  expect(one.id).toBe(duplicate.id);
  expect(agent.prompts.length).toBe(1);
  expect((await snapshot()).map(r => r.userText)).toEqual(['第一问', '第二问']);
  gate.resolve('第一答');
  expect((await completedReply(two)).text).toBe('第二答');
  expect(agent.prompts[1]).toContain('第一答');
  expect((await send('第一问')).text).toBe('第一答');
  expect(agent.prompts.length).toBe(2);
});

test('停止保留部分文字，撤销排队，迟到的增量和最终结果都无效', async () => {
  const gate = Promise.withResolvers<string>();
  let signal: AbortSignal | undefined;
  const agent = fakeAgent();
  agent.ask = async (_, opts) => {
    signal = opts?.signal;
    opts?.onLog?.(delta('{"reply":"海风'));
    await gate.promise;
    opts?.onLog?.(delta('吹来'));
    return '海风吹来';
  };
  setAgentOverride(agent);
  const one = await send('写一段话'), two = await send('再来一次');
  const stop = (id: string) => request('replies/' + id + '/stop', {});
  expect((await stop(two.id)).status).toBe('stopped');
  const stopped = await stop(one.id);
  expect(signal?.aborted).toBe(true);
  expect(stopped).toMatchObject({ text: '海风', status: 'stopped' });
  gate.resolve('');
  await Bun.sleep(10);
  expect(await stop(one.id)).toEqual(stopped);
  expect((await snapshot()).map(r => r.text)).toEqual(['海风', '']);
});

test('停止会中止真实子进程，不用等超时', async () => {
  const agent = new ClaudeAdapter(['bun', '-e', `
    const delta = { type: 'text_delta', text: '{"reply":"' + process.pid };
    console.log(JSON.stringify({ type: 'stream_event', event: { delta } }));
    await Bun.sleep(20000);
  `, '--']);
  setAgentOverride(agent);
  const reply = await send('运行');
  await until(() => !!listProjectReplies(projectId)[0].text);
  const pid = Number(listProjectReplies(projectId)[0].text);
  await request('replies/' + reply.id + '/stop', {});
  await until(() => {
    try { process.kill(pid, 0); return false; } catch { return true; }
  });
  expect(() => process.kill(pid, 0)).toThrow();
});

test('服务重启保留已写文字，不重放操作', () => {
  saveProjectReply({ projectId, id: 'r', text: '海风', userText: '写', status: 'pending', revision: 2, createdAt: '' });
  recoverReplies();
  expect(listProjectReplies(projectId)[0]).toMatchObject({ text: '海风', status: 'failed', revision: 3 });
});

test('分片转义、工具活动和思考隔离，绝不推送命令、脚本或其它 JSON 字段', () => {
  const text = '海风"\\\n😀';
  const encoded = JSON.stringify({ reply: text, script: '私有' });
  for (let i = 0; i <= encoded.length; i++) expect(text.startsWith(partialReply(encoded.slice(0, i)) ?? '')).toBe(true);
  expect(partialReply('{"reply":"\\uD83D\\uDE')).toBe('');
  expect(partialReply('{"reply":"\\uD83D\\uDE00')).toBe('😀');
  const changes: string[] = [];
  const log = chatStream(3, (activity, text) => changes.push(text ?? activity));
  log(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'cat private' } }));
  log(JSON.stringify({ type: 'tool_execution_start', name: 'webfetch', args: 'private' }));
  log(JSON.stringify({ type: 'message_update', delta: { kind: 'thinking', text: 'private' } }));
  log(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: encoded } } }));
  expect(changes).toEqual(['在看 3 个素材', '在读链接', text]);
});

test('一个对话失败不阻塞其它对话，也不泄露 CLI 日志；下一轮继续执行', async () => {
  const gate = Promise.withResolvers<void>();
  const agent = fakeAgent();
  let calls = 0;
  agent.ask = async (_, opts) => {
    if (++calls === 1) {
      opts?.onLog?.(delta('{"reply":"海边'));
      await gate.promise;
      throw Error('/private/assistant.log');
    }
    return '下一轮';
  };
  setAgentOverride(agent);
  const first = await send('等一下');
  const second = await send('第二条');
  const other = await request('projects/' + projectId + '/conversations', {});
  const parallel = await request('projects/' + projectId + '/chat', { conversationId: other.id, text: '另一条' });
  expect((await completedReply(parallel)).status).toBe('done');
  expect((await snapshot()).map(r => r.status)).toEqual(['pending', 'pending']);
  gate.resolve();
  const failed = await completedReply(first);
  expect(failed).toMatchObject({ status: 'failed', text: '海边' });
  expect(failed.error).not.toContain('private');
  expect((await completedReply(second)).status).toBe('done');
});

test('reply streams even when the model writes other fields first', () => {
  expect(partialReply('{"action":"reply","reply":"海边的清')).toBe('海边的清');
  expect(partialReply('```json\n{\n  "action": "reply",\n  "reply": "早')).toBe('早');
  expect(partialReply('{"action":"reply","brief":"写 \\"reply\\": 的说明","reply":"对')).toBe('对');
});
