import { emit } from '../events';
import { newId } from '../ids';
import { afterCommit, stores, transaction } from '../store';
import type { Job, JobKind } from '../types';

export { emit, onEvent } from '../events';

const MAX_PARALLEL = 2;
const MAX_LOG = 300;
/** 制作阶段沿用助手已有的进展日志，不另行安排流程。 */
export const FILM_STAGES = ['写稿', '配音', '配画面', '渲染', '检查'];
let running = 0;
const queue: (() => void)[] = [];
const done = new Map<string, Promise<Job>>();
const cancellable = new Map<string, AbortController>();

/** 桌面退出能按原参数重新排队的工作任务。 */
export function resumable(job: Job) {
  return job.kind === 'produce' && job.videoAction === 'film' && !!job.workId && !!job.request;
}

export function jobStage(job: Job): Job['stage'] {
  if (job.status === 'queued') return { label: '排队中', step: 0, total: FILM_STAGES.length };
  if (job.status !== 'running' || job.videoAction !== 'film') return undefined;
  const last = job.log.at(-1) ?? '';
  let step = 0;
  if (last.startsWith('等你回复：')) step = 1;
  else if (/^正在整理 \d+ 份素材$/.test(last)) step = 0;
  else if (/检查成片|核对拼接|转写/.test(last)) step = 4;
  else if (/渲染|导出|成片|合成|处理音画/.test(last)) step = 3;
  else if (/画面|镜头|素材|图片|构图|字幕|拼|剪/.test(last)) step = 2;
  else if (/配音|旁白|声音|语音|文案|台词|写稿|脚本|思考/.test(last)) step = 1;
  return { label: last.startsWith('等你回复：') ? '等你回复' : FILM_STAGES[step], step, total: FILM_STAGES.length };
}

function save(id: string, patch: Partial<Job>): Job {
  const job = stores.jobs.update(id, (j) => ({ ...j, ...patch }));
  emit({ type: 'job', id });
  return job;
}

type Worker = (log: (l: string) => void, signal: AbortSignal, jobId: string) => Promise<void | { resultWorkId: string }>;

export function enqueue(kind: JobKind, refs: Pick<Job, 'workId' | 'projectId' | 'videoAction' | 'batchId' | 'request'>, fn: Worker): Job {
  return schedule({ id: newId('job'), kind, ...refs, status: 'queued', log: [], createdAt: new Date().toISOString() }, fn);
}

function schedule(job: Job, fn: Worker): Job {
  stores.jobs.put(job);
  afterCommit(() => launch(job, fn));
  return job;
}

function launch(job: Job, fn: Worker) {
  const controller = new AbortController();
  cancellable.set(job.id, controller);
  emit({ type: 'job', id: job.id });
  const log = (line: string) => {
    const cur = stores.jobs.get(job.id);
    if (cur) save(job.id, { log: [...cur.log, line].slice(-MAX_LOG) });
  };
  const task = new Promise<Job>((resolve) => {
    const aborted = (reason: unknown) => {
      cancellable.delete(job.id);
      const restart = reason === 'restart' && resumable(job);
      try {
        resolve(save(job.id, restart
          ? { status: 'interrupted', error: '桌面退出打断了制作', finishedAt: new Date().toISOString() }
          : { status: 'cancelled', finishedAt: new Date().toISOString() }));
      } catch (e) {
        resolve(save(job.id, { status: 'failed', error: (e as Error).message, finishedAt: new Date().toISOString() }));
      }
    };
    const start = async () => {
      running++;
      save(job.id, { status: 'running' });
      try {
        const result = await fn(log, controller.signal, job.id);
        resolve(save(job.id, { ...result, status: 'done', finishedAt: new Date().toISOString() }));
      } catch (e) {
        if (controller.signal.aborted) aborted(controller.signal.reason);
        else resolve(save(job.id, { status: 'failed', error: (e as Error).message, finishedAt: new Date().toISOString() }));
      } finally {
        cancellable.delete(job.id);
        running--;
        queue.shift()?.();
      }
    };
    if (running < MAX_PARALLEL) start();
    else {
      queue.push(start);
      controller.signal.addEventListener('abort', () => {
        const index = queue.indexOf(start);
        if (index < 0) return;
        queue.splice(index, 1);
        aborted(controller.signal.reason);
      }, { once: true });
    }
  });
  done.set(job.id, task);
  void task.then(() => { if (done.get(job.id) === task) done.delete(job.id); });
}

export const getJob = (id: string) => stores.jobs.get(id);

export async function cancelJob(id: string) {
  const controller = cancellable.get(id);
  if (!controller || !getJob(id)?.videoAction) return;
  controller.abort();
  return waitForJob(id);
}

/** Resolves after the worker has finished, including cancellation cleanup. */
export function waitForJob(id: string): Promise<Job> {
  return done.get(id) ?? Promise.resolve(stores.jobs.get(id)!);
}

export async function stopJobs() {
  // Cancel queued workers first so a freed slot cannot start another job on exit.
  // The restart reason lets recovery tell a desktop exit from a user cancel.
  for (const controller of [...cancellable.values()].reverse()) controller.abort('restart');
  await Promise.all([...done.values()]);
}

/** 启动时把桌面退出打断的任务标出来，并按原参数重新排队可恢复的成片任务。 */
export function recoverJobs(restart?: (job: Job) => boolean): Job[] {
  const now = new Date().toISOString();
  const stale = [...stores.jobs.active(), ...stores.jobs.interrupted()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  transaction(() => {
    for (const job of stale) stores.jobs.put(resumable(job)
      ? { ...job, status: 'interrupted', error: '桌面退出打断了制作', finishedAt: job.finishedAt ?? now }
      : { ...job, status: 'failed', error: '服务重启，任务中断', finishedAt: now });
  });
  const latest = new Map<string, Job>();
  for (const job of stale) if (resumable(job)) latest.set(job.workId!, job);
  const restarted: Job[] = [];
  for (const job of latest.values()) {
    try {
      if (restart?.(job)) restarted.push(job);
    } catch { /* 恢复失败时保留被中断状态，用户仍可手动重新制作。 */ }
  }
  return restarted;
}
