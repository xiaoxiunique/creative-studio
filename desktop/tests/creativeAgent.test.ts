import { beforeEach, expect, test } from 'bun:test';
import { runCreativeAgent, type ChatMessage, type Llm } from '../server/creativeAgent';
import { saveMaterialText } from '../server/materials';
import { createProject } from '../server/projects';
import type { ReplyTask } from '../server/replyQueue';
import { stores } from '../server/store';
import { freshHome } from './helpers';

let projectId: string, noteId: string;
beforeEach(() => {
  freshHome();
  projectId = createProject({ name: '海边', type: 'general' }).id;
  const { material } = saveMaterialText({ kind: 'note', text: '傍晚的海边，风停了', projectId, capturedAt: new Date().toISOString(), clientId: 'c1' });
  stores.materials.put({ ...material, understanding: '一段关于傍晚海边的随记' });
  noteId = material.id;
});

function task() {
  const progress: [string, string | undefined][] = [];
  const t: ReplyTask = { signal: new AbortController().signal, progress: (a, x) => progress.push([a, x]), finish: r => r };
  return { t, progress };
}

/** 按剧本出牌的模型：每次调用取下一步，记下它收到的消息。 */
function scripted(steps: { text?: string[]; tools?: { name: string; args: object }[] }[]) {
  const seen: ChatMessage[][] = [];
  const llm: Llm = async (messages, _tools, onText, onTool) => {
    seen.push(structuredClone(messages));
    const step = steps.shift() ?? {};
    for (const part of step.text ?? []) onText(part);
    for (const call of step.tools ?? []) onTool(call.name);
    return { content: (step.text ?? []).join(''),
      toolCalls: (step.tools ?? []).map((c, i) => ({ id: 'call' + i, name: c.name, arguments: JSON.stringify(c.args) })) };
  };
  return { llm, seen };
}

const turn = (text: string) => ({ projectId, conversationId: projectId, projectName: '海边', goal: '', text,
  attachmentIds: [], history: [], describe: () => undefined });

test('a plain answer streams as it is written', async () => {
  const { t, progress } = task();
  const { llm } = scripted([{ text: ['海边', '的清晨'] }]);
  const done = await runCreativeAgent(turn('写一句海边'), t, llm);
  expect(done.text).toBe('海边的清晨');
  expect(progress.map(p => p[1])).toEqual(['海边', '海边的清晨']);
});

test('write_script puts the script on its card and the answer continues in a new paragraph', async () => {
  const { t, progress } = task();
  const { llm } = scripted([{ text: ['好的，'], tools: [{ name: 'write_script', args: { script: '今天的海很安静。' } }] }, { text: ['按傍晚的节奏写的。'] }]);
  const done = await runCreativeAgent(turn('帮我写个口播稿'), t, llm);
  expect(done.script).toBe('今天的海很安静。');
  expect(done.text).toBe('好的，\n\n按傍晚的节奏写的。');
  expect(progress.some(p => p[0] === '在写口播稿')).toBe(true);
});

test('propose_film only proposes, keeping project materials', async () => {
  const { t } = task();
  const { llm } = scripted([{ tools: [{ name: 'propose_film', args: { brief: '做一条傍晚海边的短片', materialIds: [noteId, 'mat_other'] } }] },
    { text: ['我整理了一个方案，确认后就开工。'] }]);
  const done = await runCreativeAgent(turn('做一条海边的视频'), t, llm);
  expect(done.brief).toBe('做一条傍晚海边的短片');
  expect(done.materialIds).toEqual([noteId]);
  expect(done.jobId).toBeUndefined();
  expect(stores.works.forProject(projectId)).toHaveLength(0);
});

test('search_materials hands the model what each material is about', async () => {
  const { t } = task();
  const { llm, seen } = scripted([{ tools: [{ name: 'search_materials', args: { query: '海边' } }] }, { text: ['找到一条傍晚的随记。'] }]);
  await runCreativeAgent(turn('我之前记过海边吗'), t, llm);
  const result = seen[1].at(-1)!;
  expect(result.role).toBe('tool');
  expect(result.content).toContain(noteId);
  expect(result.content).toContain('一段关于傍晚海边的随记');
});

test('earlier attachments are described by kind, length, local time and understanding status', async () => {
  const { t } = task();
  const { material } = saveMaterialText({ kind: 'note', text: '', projectId, capturedAt: '2026-12-14T16:16:00.000Z', clientId: 'v1' });
  stores.materials.put({ ...material, kind: 'video', duration: 65, stage: 'working', understanding: undefined, text: undefined });
  const history = [{ id: 'r1', projectId, conversationId: projectId, userText: '', attachmentIds: [material.id], materialIds: [material.id],
    text: '', createdAt: '2026-12-14T16:16:00.000Z', status: 'done' as const }];
  const { llm, seen } = scripted([{ text: ['好'] }]);
  await runCreativeAgent({ ...turn('请把这段口播剪成视频'), history, tzOffset: 480 }, t, llm);
  const all = seen[0].map(m => m.content).join('\n');
  expect(all).toContain('视频');
  expect(all).toContain('1:05');
  expect(all).toContain('还在理解');
  expect(all).toContain('12-15 00:16');
});
