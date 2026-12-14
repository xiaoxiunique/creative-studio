import type { Settings } from "@shared/types";
import { ports } from "../ports";
import { log } from "./log";
import { LINK_PORT, tailnetAddress } from "./link";
import { loadSettings } from "./settings";

/// 自动更新（electron-updater，generic 源）：发布用的那台电脑打包后把 zip 和 latest-mac.yml 放进自己的 updates 目录，
/// 经 /link/updates 给出去；设了「另一台电脑」的从它取，自己开着接收端的从自己取。每 4 小时看一次，下好了等闲下来
/// （没在检测、续登录、登录，没有 MCP 调用在跑）再重启装上。签名一直用同一张证书，辅助功能等授权不会丢。

const CHECK_EVERY_MS = 4 * 3600_000;
const IDLE_POLL_MS = 60_000;

export interface Feed { url: string; token: string }

/** 从哪取更新：另一台电脑优先，其次自己的接收端；都没有就不自动更新 */
export function updateFeed(settings: Settings, tailnet: string | null): Feed | null {
  if (settings.linkTarget) return { url: `${settings.linkTarget.replace(/\/$/, "")}/link/updates`, token: settings.linkTargetToken };
  if (settings.linkListen && settings.linkToken && tailnet) return { url: `http://${tailnet}:${LINK_PORT}/link/updates`, token: settings.linkToken };
  return null;
}

export interface UpdateStatus { version: string; feed: string | null; available: string | null; downloaded: string | null; lastCheck: number | null; error: string | null }

const status: UpdateStatus = { version: "", feed: null, available: null, downloaded: null, lastCheck: null, error: null };
let listener: () => void = () => {};
export const updateStatus = (): UpdateStatus => ({ ...status, version: ports().system.appVersion() });
export const onUpdateStatus = (fn: () => void) => { listener = fn; };

/** busy：现在有活在跑（检测、续登录、登录窗口、MCP 调用），不能重启 */
export async function startUpdater(busy: () => boolean): Promise<void> {
  // electron-updater 是 CommonJS，autoUpdater 是取值函数定义的，动态 import 时只在 default 上
  const updater = await import("electron-updater");
  const autoUpdater = updater.autoUpdater ?? (updater as unknown as { default: typeof updater }).default.autoUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (m: unknown) => log.info("Update", String(m)), warn: (m: unknown) => log.info("Update", String(m)),
    error: (m: unknown) => log.error("Update", String(m)), debug: () => {},
  };
  autoUpdater.on("error", (error) => { status.error = error.message; listener(); });
  autoUpdater.on("update-available", (info) => { status.available = info.version; listener(); });
  autoUpdater.on("update-downloaded", (info) => {
    status.downloaded = info.version;
    listener();
    log.info("Update", `新版本 ${info.version} 下好了，等闲下来重启装上`);
    const timer = setInterval(() => {
      if (busy()) return;
      clearInterval(timer);
      ports().system.notify("薯薯桌面版", `更新到 ${info.version}，马上重启`);
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 3000);
    }, IDLE_POLL_MS);
  });
  const check = async () => {
    const feed = updateFeed(loadSettings(), tailnetAddress());
    status.feed = feed?.url ?? null;
    if (!feed) return listener();
    autoUpdater.setFeedURL({ provider: "generic", url: feed.url });
    autoUpdater.requestHeaders = { authorization: `Bearer ${feed.token}` };
    status.lastCheck = Date.now();
    status.error = null;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      status.error = error instanceof Error ? error.message : String(error);
    }
    listener();
  };
  setTimeout(() => void check(), 60_000);
  setInterval(() => void check(), CHECK_EVERY_MS);
  checkNow = check;
}

let checkNow: () => Promise<void> = async () => {};
/** 设置页「检查更新」 */
export const checkForUpdates = () => checkNow();
