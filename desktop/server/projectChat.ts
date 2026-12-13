import { getAgent } from './agents/registry';
import type { AgentAdapter } from './agents/types';
import { database } from './db';
import { emit } from './events';
import { creativeSpace } from './freeplay';
import { HttpError } from './http/router';
import { newId } from './ids';
import { cachedScan } from './media/footage';
import { stores } from './store';
import type { Material, ProjectReply } from './types';

const KIND_LABELS: Record<Material['kind'], string> = {
  photo: '照片',
  screenshot: '截图',
  video: '视频',
  voice: '语音',
  note: '文字',
  link: '链接',
};

export function listProjectReplies(projectId: string): ProjectReply[] {
  return database()
    .query<{ data: string }, [string]>('SELECT data FROM project_replies WHERE project_id = ? ORDER BY seq')
    .all(projectId)
    .map((row) => JSON.parse(row.data) as ProjectReply);
}

export function saveProjectReply(reply: ProjectReply): ProjectReply {
  database()
    .query('INSERT INTO project_replies(project_id, data) VALUES (?, ?)')
    .run(reply.projectId, JSON.stringify(reply));
  emit({ type: 'project', id: reply.projectId });
  return reply;
}

function summarizeKinds(items: Material[]): string {
  const counts = new Map<Material['kind'], number>();
  for (const m of items) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
  return [...counts.entries()].map(([k, n]) => `${n} 份${KIND_LABELS[k]}`).join('、');
}

function fallbackReply(text: string, items: Material[]): string {
  const visual = items.filter((m) => m.kind !== 'note' && m.kind !== 'link');
  if (visual.length > 0 && text) {
    return `收到你发的 ${summarizeKinds(visual)} 和说明，我已经按日期和内容收进素材库。要不要现在用这些素材开始做一条视频？`;
  }
  if (visual.length > 0) {
    return `收到 ${summarizeKinds(visual)}，已经自动按日期和内容归类整理好。随时告诉我你想做成什么感觉的视频。`;
  }
  return '记下了你的想法。可以顺手补几张照片或视频素材，也可以直接点“用它制作视频”让我开始剪辑。';
}

function buildChatPrompt(projectName: string, text: string, items: Material[]): string {
  const lines = [
    `你是「拾帧」的 AI 创作搭档，当前空间是「${projectName}」。`,
    '用户刚在手机聊天窗口给你发了一条消息或一批素材。请用自然、亲切、简洁的口语中文回复（1-3 句，不超过 90 字），不要用 Markdown 列表或标题。',
    '回复要点：确认收到素材/想法、结合可见识别信息给出简短回应或整理提示，并自然引导下一步（例如补充素材或做成短片）。',
  ];
  if (text) lines.push(`用户说：${text}`);
  if (items.length) {
    lines.push('附带素材：');
    for (const m of items) {
      const scan = cachedScan(m);
      const labels = [...new Set((scan?.frames ?? []).flatMap((f) => f.labels ?? []))].slice(0, 6);
      const ocr = (scan?.frames ?? []).map((f) => f.text?.trim()).filter(Boolean).join(' / ').slice(0, 80);
      const info = [KIND_LABELS[m.kind]];
      if (labels.length) info.push(`画面识别：${labels.join('、')}`);
      if (ocr) info.push(`画面文字：${ocr}`);
      if (m.text && m.kind === 'voice') info.push(`语音转写：${m.text.slice(0, 80)}`);
      lines.push(`- ${info.join('；')}`);
    }
  }
  return lines.join('\n');
}

export async function replyInProjectChat(
  projectId: string,
  input: { text?: string; materialIds?: string[]; agent?: AgentAdapter },
): Promise<ProjectReply> {
  const space = creativeSpace(projectId);
  if (!space) throw new HttpError(404, `未找到项目 ${projectId}`);

  const text = (input.text ?? '').trim();
  const ids = [...new Set((input.materialIds ?? []).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  const items = ids
    .map((id) => stores.materials.get(id))
    .filter((m): m is Material => Boolean(m && m.projectId === projectId));

  if (!text && !items.length) throw new HttpError(400, '缺少消息内容或素材');

  let replyText = '';
  try {
    const adapter = input.agent ?? getAgent(space.settings.production);
    const raw = await adapter.ask(buildChatPrompt(space.name, text, items), {
      model: space.settings.production.model,
    });
    replyText = raw.trim().replace(/^["「]|["」]$/g, '').slice(0, 260);
  } catch {
    replyText = '';
  }

  if (!replyText) replyText = fallbackReply(text, items);

  return saveProjectReply({
    id: newId('mat').replace('mat_', 'rep_'),
    projectId,
    text: replyText,
    materialIds: items.length ? items.map((m) => m.id) : undefined,
    createdAt: new Date().toISOString(),
  });
}
