import { withoutPaths } from './titles';
import { database } from './db';
import { emit } from './events';
import { creativeSpace } from './freeplay';
import { HttpError } from './http/router';
import { newId } from './ids';
import { deleteWork } from './library';
import { stores, transaction } from './store';
import type { ConversationSummary, Material, ProjectReply, Work } from './types';

// 一条对话有三种身份：项目默认对话（id 即项目）、另起的想法对话、作品自己的对话。
// 作品并入来源对话后，第三种只留给没有来源的作品，移动或删除它都不必复制消息。
export function conversationProject(id: string) {
  if (typeof id !== 'string' || !id) throw new HttpError(404, '未找到本项目的想法对话');
  const idea = database().query<{ project_id: string }, [string]>(
    'SELECT project_id FROM idea_conversations WHERE id=?').get(id);
  if (idea) {
    if (!creativeSpace(idea.project_id)) throw new HttpError(404, '未找到本项目的想法对话');
    return idea.project_id;
  }
  if (creativeSpace(id)) return id;
  const work = stores.works.get(id);
  if (work && !work.conversationId && creativeSpace(work.projectId)) return work.projectId;
  throw new HttpError(404, '未找到本项目的想法对话');
}

export function requireIdea(projectId: string, id = projectId) {
  if (id === projectId) return id;
  if (typeof id !== 'string') throw new HttpError(404, '未找到本项目的想法对话');
  const known = database().query('SELECT 1 FROM idea_conversations WHERE project_id=? AND id=?').get(projectId, id)
    || stores.works.forConversation(id).some(w => w.id === id && w.projectId === projectId);
  if (!known) throw new HttpError(404, '未找到本项目的想法对话');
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

/**
 * 删除对话：消息和对话本身删掉，素材留在素材库。
 * 从这条对话开工的作品不删，只是回到自己的对话；作品自己的对话（旧作品）删掉等于删作品。
 */
export function deleteConversation(id: string) {
  const projectId = conversationProject(id);
  requireIdea(projectId, id);
  const standalone = stores.works.get(id);
  if (standalone && !standalone.conversationId) {
    deleteWork(standalone);
    emit({ type: 'project', id: projectId });
    return;
  }
  const detached = stores.works.forConversation(id).filter(w => w.conversationId === id);
  transaction(() => {
    database().query('DELETE FROM project_replies WHERE conversation_id=?').run(id);
    database().query('DELETE FROM idea_conversations WHERE id=?').run(id);
    stores.works.detachConversation(id);
    emit({ type: 'project', id: projectId });
    for (const work of detached) emit({ type: 'work', id: work.id });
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
  return [...withoutPaths(text).replace(/\s+/g, ' ')].slice(0, 22).join('').replace(/[，,、：:；;]+$/, '').trim();
}

/** 作品最近一次动静：开工、成片、批注、制作提问和最后一张任务回执。 */
export function workUpdatedAt(w: Work, job = stores.jobs.latestForWork(w.id)) {
  return [w.createdAt, w.comments.at(-1)?.createdAt, w.versions.at(-1)?.createdAt,
    stores.works.conversation(w.id, 1)[0]?.createdAt, job?.finishedAt ?? job?.createdAt]
    .reduce<string>((max, value) => value && value > max ? value : max, '');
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
  const owned = new Map<string, Work[]>();
  for (const w of films) if (w.conversationId) {
    const list = owned.get(w.conversationId) ?? [];
    list.push(w);
    owned.set(w.conversationId, list);
  }
  const activity = new Map(films.map(w => [w.id, workUpdatedAt(w)]));
  // 没说过话的想法对话不进列表，对话里的作品也不会让空对话冒出来。
  const threads: ConversationSummary[] = ideas.filter(i => i.first).map(({ id, created, first, last }) => {
    const r: ProjectReply | null = first && JSON.parse(first);
    const works = owned.get(id) ?? [];
    const updatedAt = works.reduce((max, w) => (activity.get(w.id) ?? '') > max ? activity.get(w.id)! : max, last || created);
    const recent = works.reduce<Work | undefined>((pick, w) =>
      !pick || (activity.get(w.id) ?? '') > (activity.get(pick.id) ?? '') ? w : pick, undefined);
    // 作者没有写字时会自动生成「1 段语音」「6 张照片」等数量标题；已有作品时优先用作品标题。
    const userTitle = r?.userText ? shortTitle(r.userText) : '';
    const mediaTitle = r ? shortTitle(materialsName(r.materialIds, projectId)) : '';
    const fallbackTitle = r ? shortTitle(r.brief || r.text) : '';
    const title = userTitle || recent?.title || mediaTitle || fallbackTitle || '新对话';
    return { id, title, updatedAt, workId: recent?.id };
  });
  // 没有来源对话的作品自己就是一条对话，标题用作品标题。
  for (const w of films) {
    if (w.conversationId) continue;
    threads.push({ id: w.id, workId: w.id, title: w.title, updatedAt: activity.get(w.id)! });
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
    workList: films.map(w => ({ id: w.id, title: w.title, version: w.currentVersion, conversationId: w.conversationId ?? w.id,
      status: stores.jobs.latestForWork(w.id)?.status ?? (w.currentVersion ? '待审片' : '待制作') })),
  };
}

/** 对话的完整时间线：本对话的消息 + 来源作品的制作对话、版本和作品卡，按时间排。 */
export function conversationReplies(projectId: string, conversationId: string, replies: ProjectReply[]) {
  const works = stores.works.forConversation(conversationId).filter(w => w.projectId === projectId);
  const opened = new Set(replies.flatMap(r => r.workId ? [r.workId] : []));
  const entries: { sort: string; rank: number; reply: ProjectReply }[] = replies.map(reply => ({
    sort: reply.createdAt, rank: 0, reply: { ...reply, entry: reply.proposalId && reply.workId ? 'receipt' : reply.entry },
  }));
  const time = (value?: string) => {
    const parsed = value ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  // 开始制作、修改要求从对话发起时，同一句话会同时留在 project_replies 和作品对话里。用户自己的气泡只画一次。
  const said = replies.filter(r => r.userText).map(r => ({ text: r.userText!, at: time(r.createdAt) }));
  const jobs = stores.jobs.all();
  for (const w of works) {
    if (!opened.has(w.id)) entries.push({ sort: w.createdAt, rank: 1, reply: {
      id: 'work:' + w.id, projectId, conversationId, workId: w.id, entry: 'work', text: '', createdAt: w.createdAt } });
    const receipt = replies.find(r => !!r.proposalId && r.workId === w.id);
    const startedHere = !!receipt;
    const versions = new Map(w.versions.map(v => [v.n, v]));
    for (const [i, turn] of stores.works.conversation(w.id).entries()) {
      const createdAt = turn.createdAt ?? w.createdAt;
      const matched = turn.message ? said.find(s => s.text === turn.message && Math.abs(s.at - time(createdAt)) < 600000) : undefined;
      // 开工要求或修改要求已经由对话里的消息显示时，这一轮只留助手的问答。
      // 提问排在对应回答之前；版本说明紧跟版本卡成组，不拆散在版本卡前后。
      const hidden = !!matched || (i === 0 && startedHere);
      if (hidden) {
        const answer = turn.reply.trim();
        const show = answer && answer !== '收到，开始做。';
        if (!show && !turn.question) continue;
        const delivered = turn.versionN != null ? versions.get(turn.versionN) : undefined;
        let at = createdAt;
        let rank = 1;
        if (show) {
          if (delivered && delivered.parent != null) {
            at = delivered.createdAt;
          } else {
            const job = jobs.find(j => j.workId === w.id && j.createdAt === createdAt);
            at = job?.finishedAt ?? createdAt;
          }
        } else if (turn.question && matched) {
          const floor = receipt ? Math.max(time(w.createdAt), time(receipt.createdAt)) : time(w.createdAt);
          if (time(at) >= matched.at) {
            at = new Date(Math.max(floor, matched.at - 1)).toISOString();
          }
          rank = matched.at <= floor ? 1 : -1;
        }
        entries.push({ sort: at, rank, reply: {
          id: `turn:${w.id}:${turn.seq}:${show ? 'done' : 'ask'}`, projectId, conversationId, workId: w.id, entry: 'turn',
          question: turn.question, text: show ? answer : '', materialIds: turn.materialIds,
          versionN: turn.versionN, seq: turn.seq, createdAt: at } });
        continue;
      }
      const delivered = turn.versionN != null ? versions.get(turn.versionN) : undefined;
      const at = !turn.message && !turn.question && turn.reply.trim() && delivered && delivered.parent != null
        ? delivered.createdAt : createdAt;
      entries.push({ sort: at, rank: 1, reply: {
        id: `turn:${w.id}:${turn.seq}`, projectId, conversationId, workId: w.id, entry: 'turn',
        question: turn.question, userText: turn.message, text: turn.reply,
        materialIds: turn.materialIds, versionN: turn.versionN, seq: turn.seq, createdAt: at } });
    }
    for (const v of w.versions) {
      if (v.parent == null) continue;
      entries.push({ sort: v.createdAt, rank: 2, reply: {
        id: `version:${w.id}:${v.n}`, projectId, conversationId, workId: w.id, entry: 'version',
        versionN: v.n, text: '', createdAt: v.createdAt } });
    }
  }
  return entries.sort((a, b) => time(a.sort) - time(b.sort) || a.rank - b.rank)
    .map(entry => entry.reply);
}
