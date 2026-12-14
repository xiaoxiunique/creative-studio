import { database } from './db';
import { emit } from './events';
import { creativeSpace } from './freeplay';
import { HttpError } from './http/router';
import { newId } from './ids';
import { stores, transaction } from './store';
import type { ConversationSummary, Material, ProjectReply, Work } from './types';

// The original idea uses the project ID (including freeplay). A work is its own
// conversation: moving or deleting it never requires copying or syncing turns.
export function ideaProjectId(id: string) {
  const row = database().query<{ project_id: string }, [string]>(
    'SELECT project_id FROM idea_conversations WHERE id=?').get(id);
  const projectId = row?.project_id ?? id;
  if (!creativeSpace(projectId)) throw new HttpError(404, '未找到本项目的想法对话');
  return projectId;
}

export function requireIdea(projectId: string, id = projectId) {
  if (id !== projectId && (typeof id !== 'string' || !database()
    .query('SELECT 1 FROM idea_conversations WHERE project_id=? AND id=?').get(projectId, id)))
    throw new HttpError(404, '未找到本项目的想法对话');
  return id;
}

// 点「新对话」时，若已有一条还没说过话的想法对话就直接回到它，不再堆空会话。
function emptyIdea(projectId: string) {
  return database().query<{ id: string; created_at: string }, string[]>(`
    SELECT id, created_at FROM idea_conversations c WHERE project_id=?
      AND NOT EXISTS (SELECT 1 FROM project_replies r WHERE r.conversation_id=c.id)
    ORDER BY created_at DESC LIMIT 1`).get(projectId);
}

export function createConversation(projectId: string): ConversationSummary {
  if (!creativeSpace(projectId)) throw new HttpError(404, '未找到项目');
  const empty = emptyIdea(projectId);
  if (empty) return { id: empty.id, title: '新对话', updatedAt: empty.created_at };
  const id = newId('cnv'), updatedAt = new Date().toISOString();
  database().query('INSERT INTO idea_conversations(id, project_id, created_at) VALUES (?,?,?)')
    .run(id, projectId, updatedAt);
  emit({ type: 'project', id: projectId });
  return { id, title: '新对话', updatedAt };
}

/** 删除想法对话：消息和对话本身删掉，素材留在素材库。默认对话（id 即项目 id）删了等于清空历史。 */
export function deleteConversation(id: string) {
  const projectId = ideaProjectId(id);
  if (id !== projectId) requireIdea(projectId, id);
  transaction(() => {
    database().query('DELETE FROM project_replies WHERE conversation_id=?').run(id);
    database().query('DELETE FROM idea_conversations WHERE id=?').run(id);
    emit({ type: 'project', id: projectId });
  });
}

// 保留作者看到的原消息；交给助手时，用已校订的随记或链接理解代替原文。
export function withUnderstanding(r: ProjectReply): ProjectReply {
  if (r.text || !r.userText) return r;
  const id = r.materialIds?.at(-1);
  const m = id && stores.materials.get(id);
  return m && m.projectId === r.projectId && m.clientId === r.id && m.understanding
    ? { ...r, userText: m.understanding } : r;
}

// 标题优先用作者自己写的字；只发了素材时写「6 张照片」，不用随机文件名，也不用助手的理解。
const COUNT_NAMES: Partial<Record<Material['kind'], string>> = { photo: '张照片', screenshot: '张截图', video: '个视频', voice: '段语音' };
function materialsName(ids: string[] = [], projectId: string) {
  const ms = ids.map(id => stores.materials.get(id)).filter((m): m is Material => !!m && m.projectId === projectId);
  const note = ms.find(m => !COUNT_NAMES[m.kind]);
  if (note) return note.text || note.filename || '';
  const counts = new Map<string, number>();
  for (const m of ms) counts.set(COUNT_NAMES[m.kind]!, (counts.get(COUNT_NAMES[m.kind]!) ?? 0) + 1);
  return [...counts].map(([name, n]) => `${n} ${name}`).join('、');
}

function shortTitle(text: string) {
  return [...text.trim().replace(/\s+/g, ' ')].slice(0, 22).join('');
}

export function listConversations(projectId: string, films: Work[] = stores.works.forProject(projectId)) {
  const project = creativeSpace(projectId);
  if (!project) throw new HttpError(404, '未找到项目');
  const ideas = database().query<{ id: string; created: string; first: string | null; last: string | null }, string[]>(`
    WITH ideas(id, created) AS (
      SELECT ?, ? UNION ALL SELECT id, created_at FROM idea_conversations WHERE project_id=?
    )
    SELECT id, created,
      (SELECT data FROM project_replies WHERE conversation_id=ideas.id ORDER BY seq LIMIT 1) AS first,
      (SELECT json_extract(data,'$.createdAt') FROM project_replies WHERE conversation_id=ideas.id ORDER BY seq DESC LIMIT 1) AS last
    FROM ideas`).all(projectId, project.createdAt, projectId);
  // 没说过话的想法对话不进列表。
  const threads: ConversationSummary[] = ideas.filter(i => i.first).map(({ id, created, first, last }) => {
    const r: ProjectReply | null = first && JSON.parse(first);
    const title = r ? shortTitle(r.userText || materialsName(r.materialIds, projectId) || r.brief || r.text) : '';
    return { id, title: title || '新对话', updatedAt: last || created };
  });
  for (const w of films) {
    const job = stores.jobs.latestForWork(w.id);
    const updatedAt = [w.createdAt, w.comments.at(-1)?.createdAt, w.versions.at(-1)?.createdAt,
      stores.works.conversation(w.id, 1)[0]?.createdAt, job?.finishedAt ?? job?.createdAt]
      .reduce<string>((max, value) => value && value > max ? value : max, '');
    threads.push({ id: w.id, workId: w.id, title: w.title, updatedAt });
  }
  return threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function projectOverview(projectId: string, currentId: string, films = stores.works.forProject(projectId)) {
  const conversations = listConversations(projectId, films);
  const counts: Record<string, number> = {};
  for (const m of stores.materials.forProject(projectId)) counts[m.kind] = (counts[m.kind] ?? 0) + 1;
  return {
    materialCounts: counts,
    otherConversations: conversations.filter(c => c.id !== currentId).map(c => c.title),
    workList: films.map(w => ({ id: w.id, title: w.title, version: w.currentVersion,
      status: stores.jobs.latestForWork(w.id)?.status ?? (w.currentVersion ? '待审片' : '待制作') })),
  };
}
