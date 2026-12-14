// 拾帧自己的创作助手：模型直接写给作者看的正文，要办事时调用下面几个工具。
// 循环跑在服务端里，直连 OpenAI 兼容接口（DeepSeek 等），正文和工具进度逐段推给两端。
import { gitLog, listDir, readFile, searchText } from './localFiles';
import { dayKey, normalizeTzOffset, organizeMaterialGroups } from './materialGroups';
import { continueFilm } from './production/agentFilm';
import { canInterject, interject } from './production/live';
import { stores, transaction } from './store';
import type { Job, Material, ProjectReply } from './types';
import type { ReplyTask } from './replyQueue';

export type ToolCall = { id: string; name: string; arguments: string };
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };
/** 一次模型调用：边写边回调正文，结束时给出全部正文和工具调用。 */
export type Llm = (messages: ChatMessage[], tools: unknown[], onText: (delta: string) => void,
  onTool: (name: string) => void, signal: AbortSignal) => Promise<{ content: string; toolCalls: ToolCall[] }>;

export type AgentTurn = {
  projectId: string; conversationId: string; projectName: string; goal: string;
  text: string; attachmentIds: string[]; history: ProjectReply[]; forceReply?: boolean; tzOffset?: number;
  describe(m: Material): string | undefined;
};
export type AgentResult = Pick<ProjectReply, 'text' | 'script' | 'brief' | 'materialIds' | 'workId' | 'jobId'>;

const SYSTEM = `你是拾帧的创作搭档。作者用手机随时记下想法、照片、视频和语音，Mac 在后台把它们做成视频；你陪作者聊、帮作者想、在需要时安排制作。
说话像熟悉的朋友：简短、自然、具体，不说「收到」「已记录」这类空话，不客服腔，不每句都追问要不要做视频。可以用 Markdown（列表、表格），但别堆砌。
需要看素材就调用 search_materials / read_material；需要了解作品就调用 list_works。不要编造素材里没有的内容。作者说「这段」「刚才那个」时，指的是最近发的素材。素材还在理解时也可以直接拿去制作，制作助手会自己看原片。
写口播稿时调用 write_script，把要照着念的正文原样放进去（不带标题、镜头说明），正文里简单说一句思路即可。
作者明确要做一条新视频时，调用 propose_film 给出完整制作要求和用到的素材；这只是提议，作者点「开始制作」才会开工，不要说已经开始做了。
修改已有作品调用 revise_work；作品正在制作、要给制作助手补充要求时调用 message_production。
作者让你整理素材时调用 organize_materials。
作者提到本机的目录或文件（比如项目文件夹、文稿）时，用 list_dir / read_file / search_files / git_log 自己去看，看完再回答；这些工具只读不改。除了作者给的本机路径，不要提内部 id、文件名或命令。`;

const TOOLS = [
  fn('search_materials', '按关键词、日期或类型查找本项目素材，返回每条素材的理解摘要。', {
    query: { type: 'string', description: '关键词，可空' }, day: { type: 'string', description: 'YYYY-MM-DD 或「今天」「昨天」，可空' },
    kind: { type: 'string', enum: ['photo', 'screenshot', 'video', 'voice', 'note', 'link'] } }),
  fn('read_material', '读取一条素材的完整理解和文字内容。', { id: { type: 'string' } }, ['id']),
  fn('list_works', '列出本项目的作品：标题、版本、制作状态，以及本对话里的作品。', {}),
  fn('write_script', '写一份可以直接照着念的口播稿，界面会显示成口播稿卡片，可进提词器录制。', { script: { type: 'string' } }, ['script']),
  fn('propose_film', '提议做一条新视频：界面显示制作提议卡，作者确认后才开工。', {
    brief: { type: 'string', description: '完整制作要求，保留作者原意和刚才讨论的选择' },
    materialIds: { type: 'array', items: { type: 'string' } } }, ['brief']),
  fn('revise_work', '按作者的要求修改已有作品，出新版本。', {
    workId: { type: 'string' }, instruction: { type: 'string' }, materialIds: { type: 'array', items: { type: 'string' } } }, ['workId', 'instruction']),
  fn('message_production', '给正在制作这件作品的助手补充要求或回答它的问题。', {
    workId: { type: 'string' }, text: { type: 'string' } }, ['workId', 'text']),
  fn('organize_materials', '重新按日期和类别整理本项目素材。', {}),
  fn('list_dir', '列出作者本机某个目录的文件结构（跳过依赖和构建产物）。路径可用 ~。', {
    path: { type: 'string' }, depth: { type: 'number', description: '层数，默认 2' } }, ['path']),
  fn('read_file', '读作者本机的一个文本文件，一次最多 2 万字；remaining 大于 0 时用 offset 接着读。', {
    path: { type: 'string' }, offset: { type: 'number' } }, ['path']),
  fn('search_files', '在作者本机的目录里按关键词全文搜索，返回文件和行号。', {
    query: { type: 'string' }, path: { type: 'string' } }, ['query', 'path']),
  fn('git_log', '看作者本机某个 git 仓库最近的提交：日期、标题、改了哪些文件。', {
    path: { type: 'string' }, count: { type: 'number', description: '条数，默认 30' } }, ['path']),
];

const ACTIVITY: Record<string, string> = { search_materials: '在找素材', read_material: '在看素材', list_works: '在看作品',
  write_script: '在写口播稿', propose_film: '在整理制作提议', revise_work: '在安排修改', message_production: '在转告制作助手',
  organize_materials: '在整理素材', list_dir: '在看目录', read_file: '在读文件', search_files: '在搜文件', git_log: '在看提交记录' };

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[] = []) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

const KIND_NAME: Record<Material['kind'], string> = { photo: '照片', screenshot: '截图', video: '视频', voice: '语音', note: '随记', link: '链接' };

/** 给模型看的素材摘要：类型、本地时间、时长、理解到哪了。 */
function summarize(offset: number) {
  const local = (at: string) => new Date(Date.parse(at) + offset * 60000).toISOString().slice(5, 16).replace('T', ' ');
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  return (m: Material) => ({ id: m.id, kind: KIND_NAME[m.kind] ?? m.kind, at: local(m.capturedAt),
    ...(m.duration ? { length: clock(m.duration) } : {}),
    understanding: m.understanding ?? (m.stage === 'failed' ? '没能理解，制作时可以直接用原片'
      : m.text?.slice(0, 200) || '还在理解，制作时可以直接用原片') });
}

function historyMessages(history: ProjectReply[], summary: (m: Material) => object): ChatMessage[] {
  return history.slice(-16).flatMap((r): ChatMessage[] => {
    const attached = (r.attachmentIds ?? []).map(id => stores.materials.get(id)).filter((m): m is Material => !!m);
    const files = attached.length ? `（发了素材：${JSON.stringify(attached.map(summary))}）` : '';
    const said = (r.userText ?? '') + files;
    const answer = [r.text, r.script && '【口播稿】' + r.script, r.brief && '【制作提议】' + r.brief].filter(Boolean).join('\n');
    return [...(said ? [{ role: 'user' as const, content: said }] : []), ...(answer ? [{ role: 'assistant' as const, content: answer }] : [])];
  });
}

export async function runCreativeAgent(turn: AgentTurn, task: ReplyTask, llm: Llm): Promise<AgentResult> {
  const { projectId, conversationId } = turn;
  const offset = normalizeTzOffset(turn.tzOffset);
  const summary = summarize(offset);
  const today = new Date(Date.now() + offset * 60000).toISOString().slice(0, 10);
  const attached = turn.attachmentIds.map(id => stores.materials.get(id)).filter((m): m is Material => !!m);
  const here = stores.works.forConversation(conversationId);
  const overview = [`项目：${turn.projectName}${turn.goal ? '，目标：' + turn.goal : ''}。今天是 ${today}。`,
    here.length ? '本对话里的作品：' + here.map(w => `${w.title}（${w.id}，${w.currentVersion ? 'v' + w.currentVersion : '还没出片'}）`).join('；') : '',
    attached.length ? '这条消息附带的素材：' + JSON.stringify(attached.map(m => ({ ...summary(m), detail: turn.describe(m)?.slice(0, 1500) }))) : '',
    turn.forceReply ? '作者点了「让助手回复」，请针对这条消息给出回应。' : ''].filter(Boolean).join('\n');
  const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM + '\n\n' + overview }, ...historyMessages(turn.history, summary),
    { role: 'user', content: turn.text || '（只发了素材）' }];

  const result: AgentResult = { text: '', materialIds: [...turn.attachmentIds] };
  let shown = '';
  const tools: Record<string, (args: any) => Promise<unknown> | unknown> = {
    search_materials({ query, day, kind }) {
      const want = day === '今天' ? today : day === '昨天' ? new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10) : day;
      const words = typeof query === 'string' ? query.split(/\s+/).filter(Boolean) : [];
      return stores.materials.forProject(projectId).reverse()
        .filter(m => (!kind || m.kind === kind) && (!want || dayKey(m, offset) === want)
          && words.every(w => [m.understanding, m.text, m.filename].some(s => s?.includes(w))))
        .slice(0, 30).map(summary);
    },
    read_material({ id }) {
      const m = stores.materials.get(id);
      if (!m || m.projectId !== projectId) return { error: '没有这条素材' };
      return { ...summary(m), detail: turn.describe(m)?.slice(0, 6000) };
    },
    list_works() {
      return stores.works.forProject(projectId).reverse().slice(0, 12).map(w => {
        const job = stores.jobs.latestForWork(w.id);
        return { id: w.id, title: w.title, version: w.currentVersion, inThisConversation: (w.conversationId ?? w.id) === conversationId,
          status: job && ['queued', 'running'].includes(job.status) ? '制作中' : w.currentVersion ? '已出片' : job?.status ?? '待制作' };
      });
    },
    write_script({ script }) {
      if (typeof script !== 'string' || !script.trim()) return { error: '口播稿是空的' };
      result.script = script.trim();
      return { ok: '口播稿已显示给作者' };
    },
    propose_film({ brief, materialIds }) {
      if (typeof brief !== 'string' || !brief.trim()) return { error: '缺少制作要求' };
      const ids = (Array.isArray(materialIds) ? materialIds : []).filter(id => stores.materials.get(id)?.projectId === projectId);
      result.brief = brief.trim();
      result.materialIds = [...new Set([...result.materialIds!, ...ids])];
      return { ok: '制作提议已显示，等作者点「开始制作」' };
    },
    revise_work({ workId, instruction, materialIds }) {
      const w = stores.works.get(workId);
      if (!w || w.projectId !== projectId) return { error: '没有这件作品' };
      if (stores.jobs.active().some(j => j.workId === w.id)) return { error: '这件作品正在制作，请改用 message_production' };
      const ids = (Array.isArray(materialIds) ? materialIds : []).filter(id => stores.materials.get(id)?.projectId === projectId);
      const job: Job = transaction(() => continueFilm(w, { message: instruction, materialIds: [...new Set([...turn.attachmentIds, ...ids])],
        versionN: w.currentVersion ?? undefined }));
      result.workId = w.id; result.jobId = job.id;
      return { ok: '已开始修改，出新版本后作者会看到' };
    },
    message_production({ workId, text }) {
      const job = stores.jobs.active().find(j => j.workId === workId);
      if (!job || !canInterject(job.id)) return { error: '这件作品现在没有在制作，或还不能插话' };
      interject(job.id, text, turn.attachmentIds);
      result.workId = workId; result.jobId = job.id;
      return { ok: '已转告制作助手' };
    },
    list_dir: ({ path, depth }) => listDir(path, typeof depth === 'number' ? Math.max(1, depth) : 2),
    read_file: ({ path, offset }) => readFile(path, typeof offset === 'number' ? offset : 0),
    search_files: ({ query, path }) => searchText(query, path),
    git_log: ({ path, count }) => gitLog(path, typeof count === 'number' ? count : 30),
    async organize_materials() {
      await organizeMaterialGroups({ projectId, tzOffset: turn.tzOffset, force: true, signal: task.signal });
      return { ok: '素材已重新整理' };
    },
  };

  // 模型不再调工具就是说完了；防一个失控的循环，最多 12 步。
  for (let step = 0; step < 12; step++) {
    // 工具调用之后接着写的正文另起一段。
    let fresh = !!shown;
    const { content, toolCalls } = await llm(messages, TOOLS, delta => {
      if (fresh) { shown = shown.trimEnd() + '\n\n'; fresh = false; }
      shown += delta;
      task.progress('在写回复', shown);
    }, name => task.progress(ACTIVITY[name] ?? '在处理', shown || undefined), task.signal);
    task.signal.throwIfAborted();
    if (!toolCalls.length) break;
    messages.push({ role: 'assistant', content, tool_calls: toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) });
    for (const call of toolCalls) {
      task.progress(ACTIVITY[call.name] ?? '在处理', shown || undefined);
      let output: unknown;
      try {
        const run = tools[call.name];
        output = run ? await run(JSON.parse(call.arguments || '{}')) : { error: '没有这个工具' };
      } catch (e) { output = { error: (e as Error).message }; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) });
    }
  }
  result.text = shown.trim();
  return result;
}

/** OpenAI 兼容的流式 chat/completions，带工具调用。 */
export function openAiLlm(env = process.env): Llm {
  const base = (env.SHIZHEN_LLM_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  const model = env.SHIZHEN_LLM_MODEL || 'deepseek-flash';
  return async (messages, tools, onText, onTool, signal) => {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(150_000)]),
      headers: { Authorization: 'Bearer ' + env.SHIZHEN_LLM_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: true, messages, tools }),
    });
    if (!res.ok || !res.body) throw Error(`模型接口返回 ${res.status}`);
    const decoder = new TextDecoder();
    const calls: ToolCall[] = [];
    let buffer = '', content = '';
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
        let delta: any;
        try { delta = JSON.parse(line.slice(5)).choices?.[0]?.delta; } catch { continue; }
        if (!delta) continue;
        if (delta.content) { content += delta.content; onText(delta.content); }
        for (const t of delta.tool_calls ?? []) {
          const call = calls[t.index ?? 0] ??= { id: '', name: '', arguments: '' };
          if (t.id) call.id = t.id;
          if (t.function?.name) { call.name += t.function.name; onTool(call.name); }
          if (t.function?.arguments) call.arguments += t.function.arguments;
        }
      }
    }
    return { content, toolCalls: calls.filter(Boolean) };
  };
}
