import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Account, PageLease } from "@shared/types";
import {
  installPorts, type PageHandle, type PagePort, type PartitionPort, type SystemPort,
} from "../src/ports";

/// 测试用端口：不碰 Electron，只够业务模块加载和纯逻辑测试。

const userData = mkdtempSync(join(tmpdir(), "shushu-desktop-test-"));

export const fakeSystemPort: SystemPort = {
  userDataPath: () => userData,
  appPath: () => process.cwd(),
  appVersion: () => "test",
  notify: () => {},
  workArea: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  screenLocked: () => false,
  onUnlock: () => {},
  canUnlockScreen: () => false,
  unlockScreen: async () => {},
  lockScreen: async () => {},
};

export const fakePartitionPort: PartitionPort = {
  prepare: () => {},
  cookies: async () => [],
  setCookie: async () => {},
  flushCookies: async () => {},
  clear: async () => {},
  blockLocalWechat: () => {},
};

const page = {} as PageHandle;
const lease = (account: Account): PageLease => ({
  pageId: "page-test", accountId: account.id, owner: "test", targetId: "target-test",
  url: "about:blank", acquiredAt: Date.now(), visible: false,
});

export const fakePagePort: PagePort = {
  hidden: () => page,
  withWorker: async <T>(_account: Account, body: (page: PageHandle) => Promise<T>) => body(page),
  workerTargetId: () => null,
  load: async () => {},
  evaluate: async <T>() => undefined as T,
  evaluateExpression: async <T>() => undefined as T,
  waitFor: async () => false,
  responsive: async () => true,
  url: () => "about:blank",
  frames: () => [],
  attachDebugger: () => {},
  isDebuggerAttached: () => false,
  sendDebuggerCommand: async <T>() => undefined as T,
  onDebuggerEvent: () => () => {},
  onPage: () => {},
  setTitle: () => {},
  show: () => {},
  hide: () => {},
  isVisible: () => false,
  destroy: () => {},
  isDestroyed: () => true,
  closeWorker: () => {},
  releaseLeasesOf: () => {},
  showWorker: () => false,
  cancelWorker: () => false,
  takeCancelled: () => false,
  workerInfos: () => [],
  acquirePage: async (account: Account) => lease(account),
  releasePage: () => false,
  setLeaseVisible: () => false,
  listLeases: () => [],
  prepareQuit: () => {},
  setPagesListener: () => {},
};

export function installFakePorts(): void {
  installPorts({ page: fakePagePort, partition: fakePartitionPort, system: fakeSystemPort });
}
