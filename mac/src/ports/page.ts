import type { Account, PageLease, WorkerInfo } from "@shared/types";

/// 页面端口：业务代码只认这层，不直接碰 Electron 的 WebContents / BrowserWindow。
/// 每个 PageHandle 实际是一个账号分区里的页面（后台页、租用页、签名页），由 Electron 实现负责创建和驱动。

export type PageHandle = { readonly __pageHandle: "PageHandle" };

/** 页面里的 iframe（视频号登录框在 open.weixin.qq.com 的 iframe 里） */
export interface FrameHandle {
  readonly url: string;
  evaluate<T = unknown>(expression: string): Promise<T>;
}

export interface PagePort {
  /** 在分区里开一个隐藏页 */
  hidden(partition: string, title: string): PageHandle;
  /** 用账号的后台页做一件事（同一账号排队） */
  withWorker<T>(account: Account, body: (page: PageHandle) => Promise<T>): Promise<T>;
  workerTargetId(accountId: string): string | null;
  load(page: PageHandle, url: string, timeoutMs?: number): Promise<void>;
  /** 页面里跑一段 async 函数体（可以 await、return） */
  evaluate<T = unknown>(page: PageHandle, body: string, args?: Record<string, unknown>): Promise<T>;
  /** 页面里求一个表达式（相当于 executeJavaScript） */
  evaluateExpression<T = unknown>(page: PageHandle, expression: string): Promise<T>;
  waitFor(page: PageHandle, expression: string, timeoutMs?: number): Promise<boolean>;
  responsive(page: PageHandle, timeoutMs?: number): Promise<boolean>;
  url(page: PageHandle): string;
  frames(page: PageHandle): FrameHandle[];
  attachDebugger(page: PageHandle, protocol: string): void;
  isDebuggerAttached(page: PageHandle): boolean;
  sendDebuggerCommand<T = unknown>(page: PageHandle, method: string, params?: Record<string, unknown>): Promise<T>;
  /** 调试会话上的事件（如 Network.responseReceived）；返回取消订阅 */
  onDebuggerEvent(page: PageHandle, listener: (method: string, params: Record<string, any>) => void): () => void;
  onPage(page: PageHandle, event: "render-process-gone", listener: (...args: unknown[]) => void): void;
  setTitle(page: PageHandle, title: string): void;
  show(page: PageHandle): void;
  hide(page: PageHandle): void;
  isVisible(page: PageHandle): boolean;
  destroy(page: PageHandle): void;
  isDestroyed(page: PageHandle): boolean;
  closeWorker(accountId: string): void;
  releaseLeasesOf(accountId: string): void;
  showWorker(accountId: string, visible: boolean): boolean;
  cancelWorker(accountId: string): boolean;
  takeCancelled(accountId: string): boolean;
  workerInfos(): WorkerInfo[];
  acquirePage(account: Account, owner: string, url: string | null, visible: boolean): Promise<PageLease>;
  releasePage(pageId: string): boolean;
  setLeaseVisible(pageId: string, visible: boolean): boolean;
  listLeases(): PageLease[];
  prepareQuit(): void;
  setPagesListener(listener: () => void): void;
}

/** 壳层把 Electron 的 WebContents 交给业务代码时用；业务代码不要自己造。 */
export const asPageHandle = (value: unknown): PageHandle => value as PageHandle;
