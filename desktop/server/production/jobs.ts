import { emit } from '../events';
import { newId } from '../ids';
import { stores, transaction } from '../store';
import type { Job, JobKind } from '../types';

export { emit, onEvent } from '../events';

const MAX_PARALLEL = 2;
const MAX_LOG = 300;
let running = 0;
const queue: (() => void)[] = [];
const done = new Map<string, Promise<Job>>();
const cancellable = new Map<string, AbortController>();

function save(id: string, patch: Partial<Job>): Job {
  const job = stores.jobs.update(id, (j) => ({ ...j, ...patch }));
  emit({ type: 'job', id });
  return job;
}

type Worker = (log: (l: string) => void, signal: AbortSignal, jobId: string) => Promise<void | { resultWorkId: string }>;

export function enqueue(kind: JobKind, refs: Pick<Job, 'workId' | 'projectId' | 'videoAction'>, fn: Worker): Job {
  return schedule({ id: newId('job'), kind, ...refs, status: 'queued', log: [], createdAt: new Date().toISOString() }, fn);
}

export function resumeJob(job: Job, fn: Worker, discard: () => void) {
  return schedule({ ...job, status: 'queued', finishedAt: undefined, error: undefined }, fn, discard);
}

function schedule(job: Job, fn: Worker, discard?: () => void): Job {
  stores.jobs.put(job);
  const controller = new AbortController();
  if (job.videoAction === 'preview' || job.videoAction === 'asset' || job.videoAction === 'motion' || job.videoAction === 'motion-shot') cancellable.set(job.id, controller);
  emit({ type: 'job', id: job.id });
  const log = (line: string) => {
    const cur = stores.jobs.get(job.id);
    if (cur) save(job.id, { log: [...cur.log, line].slice(-MAX_LOG) });
  };
  const task = new Promise<Job>((resolve) => {
    const cancelled = () => {
      cancellable.delete(job.id);
      try {
        discard?.();
        resolve(save(job.id, { status: 'cancelled', resumeFrom: undefined, finishedAt: new Date().toISOString() }));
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
        if (controller.signal.aborted && e === controller.signal.reason) cancelled();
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
        cancelled();
      }, { once: true });
    }
  });
  done.set(job.id, task);
  void task.then(() => { if (done.get(job.id) === task) done.delete(job.id); });
  return job;
}

export const getJob = (id: string) => stores.jobs.get(id);

export async function cancelJob(id: string) {
  const controller = cancellable.get(id);
  if (!controller) return;
  controller.abort();
  return waitForJob(id);
}

/** Resolves after the worker has finished, including cancellation cleanup. */
export function waitForJob(id: string): Promise<Job> {
  return done.get(id) ?? Promise.resolve(stores.jobs.get(id)!);
}

export function recoverJobs(): void {
  transaction(() => {
    for (const j of stores.jobs.active()) {
      stores.jobs.put({ ...j, status: 'failed', error: '服务重启，任务中断', finishedAt: new Date().toISOString() });
    }
  });
}
