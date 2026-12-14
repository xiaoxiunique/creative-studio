import { database } from './db';
import { emit } from './events';
import { HttpError } from './http/router';
import { afterCommit, transaction } from './store';
import type { ProjectReply } from './types';

export type ReplyTask = {
  signal: AbortSignal;
  progress(activity: string, text?: string): void;
  finish(answer: ProjectReply): ProjectReply;
};

const tails = new Map<string, Promise<void>>();
const active = new Map<string, { current(): ProjectReply; stop(): ProjectReply; result: Promise<ProjectReply> }>();

function insertReply(reply: ProjectReply) {
  return transaction(() => {
    const { lastInsertRowid } = database().query('INSERT INTO project_replies(project_id, data) VALUES (?, ?)')
      .run(reply.projectId, JSON.stringify(reply));
    if (reply.batchId) database().query('INSERT INTO chat_receipts VALUES (?, ?, ?, ?)')
      .run(reply.projectId, reply.batchId, reply.id, reply.createdAt);
    emit({ type: 'project', id: reply.projectId });
    return lastInsertRowid;
  });
}

export function saveProjectReply(reply: ProjectReply) {
  insertReply(reply);
  return reply;
}

export function stopReply(id: string): ProjectReply {
  const task = active.get(id);
  if (task) return task.stop();
  const row = database().query<{ data: string }, [string]>(
    `SELECT data FROM project_replies WHERE json_extract(data,'$.id')=?`).get(id);
  if (!row) throw new HttpError(404, '未找到回复');
  return JSON.parse(row.data);
}

// 服务进程重启后不能安全地重放可能已经执行过的制作指令。
export function recoverReplies() {
  database().run(`UPDATE project_replies SET data=json_set(json_remove(data,'$.activity'),
    '$.status','failed','$.error','助手连接中断','$.revision',json_extract(data,'$.revision')+1)
    WHERE json_extract(data,'$.status')='pending'`);
}

export function waitForReply(reply: ProjectReply) {
  return active.get(reply.id)?.result ?? Promise.resolve(reply);
}

function isSilentReceipt(reply: ProjectReply) {
  return !reply.text && !reply.brief && !reply.workId && !reply.script && reply.status !== 'pending';
}

function startTask(
  seq: number | bigint,
  pending: ProjectReply,
  previous: Promise<void> | undefined,
  run: (task: ReplyTask) => Promise<ProjectReply>,
) {
  const { id, projectId, conversationId = projectId } = pending;
  const controller = new AbortController();
  const { signal } = controller;
  let current = pending;
  const write = (next: ProjectReply) => {
    if (current.status !== 'pending') return current;
    const reply = { ...next, revision: (current.revision ?? 0) + 1 };
    const changed = database().query(`UPDATE project_replies SET data=?
      WHERE seq=? AND json_extract(data,'$.id')=?`).run(JSON.stringify(reply), seq, id);
    if (!changed.changes) throw new HttpError(409, '对话已删除');
    afterCommit(() => { current = reply; });
    emit({ type: 'reply', id, reply });
    return reply;
  };
  const stop = () => {
    controller.abort();
    return write({ ...current, status: 'stopped', activity: undefined });
  };
  const task: ReplyTask = {
    signal,
    progress(activity, text = current.text) {
      if (signal.aborted || (current.activity === activity && current.text === text)) return;
      write({ ...current, activity, text });
    },
    finish: answer => write({ ...answer, activity: undefined, error: undefined, status: 'done' }),
  };

  // Only serialize turns in this conversation. A failed or cancelled turn releases the next.
  const result = (previous ?? Promise.resolve()).then(async () => {
    if (signal.aborted) return current;
    try {
      if (previous) task.progress('正在想…');
      return await run(task);
    } catch (error) {
      if (signal.aborted) return current;
      write({ ...current, status: 'failed', activity: undefined,
        error: error instanceof HttpError ? error.message : '助手未能完成请求，请重试' });
      throw error;
    }
  });
  const cleanup = () => {
    active.delete(id);
    if (tails.get(conversationId) === tail) tails.delete(conversationId);
  };
  const tail = result.then(cleanup, cleanup);
  tails.set(conversationId, tail);
  active.set(id, { current: () => current, stop, result });
  emit({ type: 'reply', id, reply: pending });
  return pending;
}

export function queueReply(initial: ProjectReply, run: (task: ReplyTask) => Promise<ProjectReply>) {
  const { projectId, conversationId = projectId } = initial;
  const previous = tails.get(conversationId);
  const pending: ProjectReply = { ...initial, status: 'pending', revision: 0,
    activity: previous ? '等待上一条回复' : '正在想…' };
  const seq = insertReply(pending);
  return startTask(seq, pending, previous, run);
}

/** 对一条已安静收下的消息强制生成回复：原地更新同一条记录，复用流式推送与停止链路。 */
export function requeueReply(id: string, run: (existing: ProjectReply, task: ReplyTask) => Promise<ProjectReply>) {
  const running = active.get(id);
  if (running) return running.current();
  const row = database().query<{ seq: number; data: string }, [string]>(
    `SELECT seq, data FROM project_replies WHERE json_extract(data,'$.id')=?`).get(id);
  if (!row) throw new HttpError(404, '未找到消息');
  const existing = JSON.parse(row.data) as ProjectReply;
  if (!isSilentReceipt(existing)) return existing;
  const conversationId = existing.conversationId ?? existing.projectId;
  const previous = tails.get(conversationId);
  const pending: ProjectReply = {
    ...existing,
    text: '',
    error: undefined,
    status: 'pending',
    revision: (existing.revision ?? 0) + 1,
    activity: previous ? '等待上一条回复' : '正在想…',
  };
  const changed = database().query(`UPDATE project_replies SET data=?
    WHERE seq=? AND json_extract(data,'$.id')=?`).run(JSON.stringify(pending), row.seq, id);
  if (!changed.changes) throw new HttpError(409, '对话已删除');
  return startTask(row.seq, pending, previous, task => run(existing, task));
}
