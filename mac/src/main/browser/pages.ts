import { randomUUID } from "node:crypto";
import type { BrowserWindow, WebContents } from "electron";
import type { Account, PageLease, WorkerInfo } from "@shared/types";
import { log } from "../log";
import { PlatformError, sleep } from "../platforms/common";
import { electron } from "../shell/electron";
import { preparePartition } from "../shell/partition-session";

/// 隐藏页面：每个账号一个常驻后台页（检测、平台读写、发布），在账号自己的分区里，所以和登录是同一个浏览器环境。
/// 同一账号的后台页操作排队执行；空闲 10 分钟自动关掉。另有「租用页面」给 AI 用：每次租一个独立隐藏页，
/// 返回 CDP 的 targetId，用 Playwright / Puppeteer / CDP 连调试端口按 targetId 找到它，用完归还。

const IDLE_CLOSE_MS = 10 * 60 * 1000;

export function hiddenWindow(partition: string, title: string): BrowserWindow {
  preparePartition(partition);
  const { BrowserWindow } = electron();
  const window = new BrowserWindow({
    show: false, width: 1280, height: 900, title,
    webPreferences: { partition, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  const contents = window.webContents;
  // 后台页没人看，别出声（视频号上传后的预览会自动带声音播放）
  contents.setAudioMuted(true);
  // 编辑页有未保存内容时会拦住离开；Electron 默认静默取消导航，后台页一律允许离开
  contents.on("will-prevent-unload", (event) => event.preventDefault());
  // 新窗口链接在当前页打开；唤起 App 的自定义 scheme 不跟
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void contents.loadURL(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!/^(https?|about|data|blob):/.test(url)) event.preventDefault();
  });
  contents.on("render-process-gone", (_event, details) => log.error("Page", `${title} 网页进程退出：${details.reason}`));
  return window;
}

export async function targetIdOf(contents: WebContents): Promise<string> {
  const dbg = contents.debugger;
  const attachedBefore = dbg.isAttached();
  if (!attachedBefore) dbg.attach("1.3");
  try {
    const { targetInfo } = await dbg.sendCommand("Target.getTargetInfo");
    return targetInfo.targetId as string;
  } finally {
    if (!attachedBefore) dbg.detach();
  }
}

/** 打开地址并等主文档加载完；被页面自己跳转打断（ERR_ABORTED）不算失败 */
export async function loadPage(contents: WebContents, url: string, timeoutMs = 30_000): Promise<void> {
  const loading = contents.loadURL(url).catch((error: any) => {
    if (error?.code === "ERR_ABORTED" || error?.errno === -3) return;
    throw PlatformError.network(`页面打开失败：${error?.code ?? error?.message ?? error}`);
  });
  const timeout = sleep(timeoutMs).then(() => {
    throw PlatformError.network("页面加载超时");
  });
  await Promise.race([loading, timeout]);
}

/** 在页面里跑一段 async 函数体（可以 await、return），返回结果 */
export async function evaluate<T = unknown>(contents: WebContents, body: string, args: Record<string, unknown> = {}): Promise<T> {
  const script = `(async (args) => { ${body} })(${JSON.stringify(args)})`;
  return (await contents.executeJavaScript(script, true)) as T;
}

/** 轮询条件（页面里的表达式为真），最多 timeoutMs */
export async function waitFor(contents: WebContents, expression: string, timeoutMs = 15_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await contents.executeJavaScript(`Boolean(${expression})`, true)) return true;
    } catch {
      // 页面正在跳转
    }
    await sleep(300);
  }
  return false;
}

interface Worker {
  window: BrowserWindow;
  accountId: string;
  targetId: string;
  busy: boolean;
  lastUsedAt: number;
  idleTimer?: NodeJS.Timeout;
}

const workers = new Map<string, Worker>();
const queues = new Map<string, Promise<unknown>>();

/** 同一账号的后台页操作排队，一次一个 */
export function exclusive<T>(accountId: string, body: () => Promise<T>): Promise<T> {
  const previous = queues.get(accountId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(body);
  queues.set(accountId, next.catch(() => {}));
  return next;
}

/** 页面还能不能执行脚本。外部调试客户端（Playwright 等）断开时机不巧，页面可能卡在「等调试器放行」，再也不执行任何东西 */
export async function responsive(contents: WebContents, timeoutMs = 3000): Promise<boolean> {
  const probe = contents.executeJavaScript("1", true).then(() => true, () => false);
  return Promise.race([probe, sleep(timeoutMs).then(() => false)]);
}

async function worker(account: Account): Promise<Worker> {
  let entry = workers.get(account.id);
  if (entry && !entry.window.isDestroyed()) {
    if (await responsive(entry.window.webContents)) return entry;
    log.error("Page", `${account.id} 的后台页没有响应，换一个新的`);
    quittingWorker(entry);
  }
  const window = hiddenWindow(account.partition, `shizhen-worker-${account.id}`);
  window.setTitle(`后台页 · ${account.nickname}（检测、发布、平台工具在这里跑）`);
  await loadPage(window.webContents, "about:blank");
  entry = { window, accountId: account.id, targetId: await targetIdOf(window.webContents), busy: false, lastUsedAt: Date.now() };
  // 用户把显示出来的后台页关掉时只是藏起来，正在跑的检测 / 发布不受影响
  window.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("show", notify);
  window.on("hide", notify);
  window.webContents.on("did-navigate", notify);
  window.on("closed", () => {
    if (workers.get(account.id)?.window === window) workers.delete(account.id);
    notify();
  });
  workers.set(account.id, entry);
  notify();
  return entry;
}

/** 用账号的后台页做一件事（排队）；结束后开始计空闲 */
export function withWorker<T>(account: Account, body: (contents: WebContents) => Promise<T>): Promise<T> {
  return exclusive(account.id, async () => {
    const entry = await worker(account);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.busy = true;
    notify();
    try {
      return await body(entry.window.webContents);
    } finally {
      entry.busy = false;
      entry.lastUsedAt = Date.now();
      notify();
      // 空闲 10 分钟自动关；用户正显示着它时不关
      entry.idleTimer = setTimeout(() => {
        if (!entry.window.isDestroyed() && !entry.window.isVisible()) quittingWorker(entry);
      }, IDLE_CLOSE_MS);
    }
  });
}

export function workerTargetId(accountId: string): string | null {
  return workers.get(accountId)?.targetId ?? null;
}

/** 绕过「关窗只隐藏」直接销毁一个后台页 */
function quittingWorker(entry: Worker) {
  workers.delete(entry.accountId);
  entry.window.removeAllListeners("close");
  if (!entry.window.isDestroyed()) entry.window.destroy();
  notify();
}

export function closeWorker(accountId: string): void {
  const entry = workers.get(accountId);
  if (entry) quittingWorker(entry);
}

const cancelled = new Set<string>();

/** 停掉账号后台页上正在跑的事（发布到一半时用）：直接关掉页面，上传、填表、等待都会跟着失败。没在跑返回 false */
export function cancelWorker(accountId: string): boolean {
  const entry = workers.get(accountId);
  if (!entry || entry.window.isDestroyed() || !entry.busy) return false;
  cancelled.add(accountId);
  quittingWorker(entry);
  return true;
}

/** 这次失败是不是 cancelWorker 停的（问一次就清掉） */
export function takeCancelled(accountId: string): boolean {
  return cancelled.delete(accountId);
}

export function workerInfos(): WorkerInfo[] {
  return [...workers.values()].filter((w) => !w.window.isDestroyed()).map((w) => ({
    accountId: w.accountId, targetId: w.targetId, url: w.window.webContents.getURL(),
    visible: w.window.isVisible(), busy: w.busy, lastUsedAt: w.lastUsedAt,
  }));
}

let quitting = false;

/** 退出时让后台页真正关掉（平时关窗只是隐藏） */
export function prepareQuit() {
  quitting = true;
}

export function showWorker(accountId: string, visible: boolean): boolean {
  const entry = workers.get(accountId);
  if (!entry || entry.window.isDestroyed()) return false;
  if (visible) entry.window.show();
  else entry.window.hide();
  return true;
}

// MARK: - 租用页面

interface Lease extends Omit<PageLease, "visible"> {
  window: BrowserWindow;
}

const leases = new Map<string, Lease>();
let onPagesChanged: () => void = () => {};
const notify = () => onPagesChanged();
const onLeasesChanged = notify;

/** 后台页、租用页有变化（新开、关掉、忙闲、地址、显示隐藏）时回调 */
export function setPagesListener(listener: () => void) {
  onPagesChanged = listener;
}

export async function acquirePage(account: Account, owner: string, url: string | null, visible: boolean): Promise<PageLease> {
  const pageId = "page-" + randomUUID().slice(0, 8);
  const window = hiddenWindow(account.partition, `shizhen-${pageId}`);
  window.setTitle(`${owner} · ${account.nickname}`);
  if (visible) window.show();
  window.on("show", notify);
  window.on("hide", notify);
  await loadPage(window.webContents, url ?? "about:blank");
  const lease: Lease = {
    pageId, accountId: account.id, owner, targetId: await targetIdOf(window.webContents),
    url: window.webContents.getURL(), acquiredAt: Date.now(), window,
  };
  window.webContents.on("did-navigate", (_e, next) => { lease.url = next; onLeasesChanged(); });
  window.on("closed", () => {
    if (leases.delete(pageId)) onLeasesChanged();
  });
  leases.set(pageId, lease);
  onLeasesChanged();
  log.info("Page", `${owner} 租用 ${pageId}（${account.id}）`);
  return publicLease(lease);
}

export function releasePage(pageId: string): boolean {
  const lease = leases.get(pageId);
  if (!lease) return false;
  leases.delete(pageId);
  if (!lease.window.isDestroyed()) lease.window.destroy();
  onLeasesChanged();
  log.info("Page", `归还 ${pageId}`);
  return true;
}

export function setLeaseVisible(pageId: string, visible: boolean): boolean {
  const lease = leases.get(pageId);
  if (!lease || lease.window.isDestroyed()) return false;
  if (visible) lease.window.show();
  else lease.window.hide();
  return true;
}

export function listLeases(): PageLease[] {
  return [...leases.values()].map(publicLease);
}

export function releaseLeasesOf(accountId: string): void {
  for (const lease of [...leases.values()]) if (lease.accountId === accountId) releasePage(lease.pageId);
}

const publicLease = ({ window, ...rest }: Lease): PageLease => ({ ...rest, visible: !window.isDestroyed() && window.isVisible() });
