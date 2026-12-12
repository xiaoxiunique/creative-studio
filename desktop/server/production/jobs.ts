import { emit } from '../events';
import { newId } from '../ids';
import { stores } from '../store';
import type { Job, JobKind } from '../types';

export { emit, onEvent } from '../events';

const MAX_PARALLEL = 2;
const MAX_LOG = 300;
let running = 0;
const queue: (() => void)[] = [];
const done = new Map<string, Promise<Job>>();

function save(id: string, patch: Partial<Job>): Job {
  const job = stores.jobs.update(id, (j) => ({ ...j, ...patch }));
  emit({ type: 'job', id });
  return job;
}

export function enqueue(kind: JobKind, refs: { workId?: string; projectId?: string },
  fn: (log: (l: string) => void) => Promise<void>): Job {
  const job = stores.jobs.put({ id: newId('job'), kind, ...refs, status: 'queued', log: [], createdAt: new Date().toISOString() });
  emit({ type: 'job', id: job.id });
  const log = (line: string) => {
    const cur = stores.jobs.get(job.id);
    if (cur) save(job.id, { log: [...cur.log, line].slice(-MAX_LOG) });
  };
  done.set(job.id, new Promise<Job>((resolve) => {
    const start = async () => {
      running++;
      save(job.id, { status: 'running' });
      try {
        await fn(log);
        resolve(save(job.id, { status: 'done', finishedAt: new Date().toISOString() }));
      } catch (e) {
        resolve(save(job.id, { status: 'failed', error: (e as Error).message, finishedAt: new Date().toISOString() }));
      } finally {
        running--;
        queue.shift()?.();
      }
    };
    if (running < MAX_PARALLEL) start(); else queue.push(start);
  }));
  return job;
}

export const getJob = (id: string) => stores.jobs.get(id);

/** resolves when the job finishes (done or failed) */
export function waitForJob(id: string): Promise<Job> {
  return done.get(id) ?? Promise.resolve(stores.jobs.get(id)!);
}

export function recoverJobs(): void {
  for (const j of stores.jobs.all()) {
    if (j.status === 'running' || j.status === 'queued') {
      stores.jobs.put({ ...j, status: 'failed', error: '服务重启，任务中断', finishedAt: new Date().toISOString() });
    }
  }
}
