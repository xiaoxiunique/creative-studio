export interface VerifyPoll<T> {
  next(timeoutMs: number): Promise<T | null>;
  verifyVisible(): Promise<boolean>;
  reclick(): Promise<void>;
  now(): number;
  deadline: number;
}

/** 验证框关掉 15 秒还没有新响应时补点一次「发布」；每 1 秒检查，不让调用方空等。 */
export async function pollAfterVerify<T>(p: VerifyPoll<T>): Promise<T> {
  let closedAt: number | null = null;
  let reclicked = false;
  while (p.now() < p.deadline) {
    const got = await p.next(Math.max(1, Math.min(1_000, p.deadline - p.now())));
    if (got) return got;
    if (await p.verifyVisible()) { closedAt = null; continue; }
    closedAt ??= p.now();
    if (!reclicked && p.now() - closedAt >= 15_000) {
      reclicked = true;
      await p.reclick();
    }
  }
  throw new Error('抖音要求短信验证（确认本人操作），10 分钟内没有完成，请验证后重发');
}
