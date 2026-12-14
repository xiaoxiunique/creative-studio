import type { WebContents } from "electron";
import type { Account, PageLease } from "@shared/types";
import type { FrameHandle, PageHandle, PagePort } from "../../ports";
import * as pages from "../browser/pages";
import { electron } from "./electron";

/// PagePort 的 Electron 实现：业务代码只拿到不透明的 PageHandle，真正的 WebContents 留在这里。

const raw = (page: PageHandle): WebContents => page as unknown as WebContents;
const handle = (contents: WebContents): PageHandle => contents as unknown as PageHandle;
const windowOf = (page: PageHandle) => electron().BrowserWindow.fromWebContents(raw(page));

export const electronPagePort: PagePort = {
  hidden(partition, title) {
    return handle(pages.hiddenWindow(partition, title).webContents);
  },
  withWorker<T>(account: Account, body: (page: PageHandle) => Promise<T>): Promise<T> {
    return pages.withWorker(account, contents => body(handle(contents)));
  },
  workerTargetId: accountId => pages.workerTargetId(accountId),
  load: (page, url, timeoutMs) => pages.loadPage(raw(page), url, timeoutMs),
  evaluate: <T>(page: PageHandle, body: string, args?: Record<string, unknown>) => pages.evaluate<T>(raw(page), body, args),
  evaluateExpression: <T>(page: PageHandle, expression: string) => raw(page).executeJavaScript(expression, true) as Promise<T>,
  waitFor: (page, expression, timeoutMs) => pages.waitFor(raw(page), expression, timeoutMs),
  responsive: (page, timeoutMs) => pages.responsive(raw(page), timeoutMs),
  url: page => raw(page).getURL(),
  frames(page): FrameHandle[] {
    return raw(page).mainFrame.framesInSubtree.map(frame => ({
      url: frame.url,
      evaluate: <T>(expression: string) => frame.executeJavaScript(expression) as Promise<T>,
    }));
  },
  attachDebugger(page, protocol) {
    const dbg = raw(page).debugger;
    if (!dbg.isAttached()) dbg.attach(protocol);
  },
  isDebuggerAttached: page => raw(page).debugger.isAttached(),
  sendDebuggerCommand: (page, method, params) => raw(page).debugger.sendCommand(method, params),
  onDebuggerEvent(page, listener) {
    const dbg = raw(page).debugger;
    const handler = (_event: unknown, method: string, params: Record<string, any>) => listener(method, params);
    dbg.on("message", handler);
    return () => dbg.off("message", handler);
  },
  onPage(page, event, listener) {
    (raw(page) as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on(event, listener);
  },
  setTitle(page, title) {
    windowOf(page)?.setTitle(title);
  },
  show(page) {
    windowOf(page)?.show();
  },
  hide(page) {
    windowOf(page)?.hide();
  },
  isVisible: page => windowOf(page)?.isVisible() ?? false,
  destroy(page) {
    windowOf(page)?.destroy();
  },
  isDestroyed: page => windowOf(page)?.isDestroyed() ?? true,
  closeWorker: accountId => pages.closeWorker(accountId),
  releaseLeasesOf: accountId => pages.releaseLeasesOf(accountId),
  showWorker: (accountId, visible) => pages.showWorker(accountId, visible),
  cancelWorker: accountId => pages.cancelWorker(accountId),
  takeCancelled: accountId => pages.takeCancelled(accountId),
  workerInfos: () => pages.workerInfos(),
  acquirePage: (account: Account, owner: string, url: string | null, visible: boolean): Promise<PageLease> =>
    pages.acquirePage(account, owner, url, visible),
  releasePage: pageId => pages.releasePage(pageId),
  setLeaseVisible: (pageId, visible) => pages.setLeaseVisible(pageId, visible),
  listLeases: () => pages.listLeases(),
  prepareQuit: () => pages.prepareQuit(),
  setPagesListener: listener => pages.setPagesListener(listener),
};
