/// 后台任务：手机经 amux 调薯薯，一次调用 15 秒内要回。fork 发布、bp 改写可能更久，就先回任务号，手机隔几秒来查。
/// 只在内存里，薯薯重启就没了；做完的留一阵（默认 30 分钟）给手机查结果。

export interface Job {
  id: string;
  kind: string;
  state: "running" | "done" | "failed";
  startedAt: number;
  finishedAt: number | null;
  result?: unknown;
  error?: string;
}

export class JobBoard {
  private jobs = new Map<string, Job>();
  private seq = 0;

  constructor(private now: () => number = Date.now, private keepMs = 30 * 60_000) {}

  start(kind: string, run: () => Promise<unknown>): string {
    this.prune();
    const id = `${kind}-${this.now().toString(36)}-${++this.seq}`;
    const job: Job = { id, kind, state: "running", startedAt: this.now(), finishedAt: null };
    this.jobs.set(id, job);
    run().then(
      (result) => Object.assign(job, { state: "done", result, finishedAt: this.now() }),
      (error) => Object.assign(job, { state: "failed", error: error instanceof Error ? error.message : String(error), finishedAt: this.now() }),
    );
    return id;
  }

  get(id: string): Job | null {
    this.prune();
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }

  private prune(): void {
    const cutoff = this.now() - this.keepMs;
    for (const [id, job] of this.jobs) if ((job.finishedAt ?? job.startedAt) < cutoff) this.jobs.delete(id);
  }
}

export const jobs = new JobBoard();
