import type { BrowserWindow, WebContentsView } from "electron";
import { platformInfo, type Account, type PlatformId } from "@shared/types";
import { appWindow, attachPageView, loadRoute } from "./browser/windows";

/// 用账号自己的分区打开平台页面（主页、创作者中心……）。和后台页同一个环境，不用注入 / 写回 Cookie，也不占后台检测。

export const SHORTCUTS: Record<PlatformId, (account: Account) => Array<{ title: string; url: string }>> = {
  xiaohongshu: (account) => [
    { title: "主页", url: `https://www.xiaohongshu.com/user/profile/${account.uid}` },
    { title: "发现", url: "https://www.xiaohongshu.com/explore" },
    { title: "创作者中心", url: "https://creator.xiaohongshu.com/new/home" },
  ],
  douyin: () => [
    { title: "创作者中心", url: "https://creator.douyin.com/creator-micro/home" },
    { title: "作品管理", url: "https://creator.douyin.com/creator-micro/content/manage" },
    { title: "主页", url: "https://www.douyin.com/user/self" },
  ],
  xianyu: () => [
    { title: "我的闲鱼", url: "https://www.goofish.com/personal" },
    { title: "首页", url: "https://www.goofish.com/" },
  ],
  channels: () => [{ title: "首页", url: "https://channels.weixin.qq.com/platform/home" }],
  weibo: (account) => [
    { title: "我的主页", url: `https://weibo.com/u/${account.uid}` },
    { title: "首页", url: "https://weibo.com/" },
  ],
  wechat_mp: () => [
    { title: "公众号后台", url: "https://mp.weixin.qq.com/" },
  ],
  toutiao: (account) => [
    { title: "创作中心", url: "https://mp.toutiao.com/profile_v4/index" },
    { title: "内容管理", url: "https://mp.toutiao.com/profile_v4/graphic/articles" },
    { title: "发图文", url: "https://mp.toutiao.com/profile_v4/graphic/publish" },
    { title: "头条主页", url: `https://www.toutiao.com/c/user/token/${account.uid}/` },
  ],
  threads: (account) => [
    { title: "我的主页", url: account.handle ? `https://www.threads.com/@${account.handle}` : "https://www.threads.com/" },
    { title: "首页", url: "https://www.threads.com/" },
  ],
  kuaishou: () => [
    { title: "创作者中心", url: "https://cp.kuaishou.com/" },
    { title: "作品管理", url: "https://cp.kuaishou.com/article/manage/video" },
    { title: "首页", url: "https://www.kuaishou.com/" },
  ],
  bilibili: (account) => [
    { title: "创作中心", url: "https://member.bilibili.com/platform/home" },
    { title: "稿件管理", url: "https://member.bilibili.com/platform/upload-manager/article" },
    { title: "投稿", url: "https://member.bilibili.com/platform/upload/video/frame" },
    { title: "我的空间", url: `https://space.bilibili.com/${account.uid}` },
  ],
  youtube: (account) => [
    { title: "Studio", url: `https://studio.youtube.com/channel/${account.uid}` },
    { title: "内容", url: `https://studio.youtube.com/channel/${account.uid}/videos/upload` },
    { title: "频道主页", url: `https://www.youtube.com/channel/${account.uid}` },
  ],
  xiaomifeng: () => [],
  zuiyou: () => [{ title: "首页", url: "https://www.izuiyou.com/" }],
};

export interface BrowserState {
  accountId: string;
  nickname: string;
  platform: PlatformId;
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  shortcuts: Array<{ title: string; url: string }>;
}

interface Entry {
  window: BrowserWindow;
  view: WebContentsView;
  account: Account;
}

const windows = new Map<string, Entry>();
let onChange: () => void = () => {};

export function setBrowserWindowsListener(listener: () => void) {
  onChange = listener;
}

export function listBrowserWindows(): Array<{ accountId: string; url: string }> {
  return [...windows.values()].filter((e) => !e.window.isDestroyed())
    .map((e) => ({ accountId: e.account.id, url: e.view.webContents.getURL() }));
}

export function openAccountBrowser(account: Account, url?: string) {
  const existing = windows.get(account.id);
  if (existing && !existing.window.isDestroyed()) {
    if (url) void existing.view.webContents.loadURL(url);
    existing.window.show();
    existing.window.focus();
    return;
  }
  const window = appWindow({ width: 1280, height: 860, title: `${platformInfo(account.platform).label} · ${account.nickname}`, show: false });
  loadRoute(window, "/browser", { account: account.id });
  window.once("ready-to-show", () => window.show());
  const view = attachPageView(window, account.partition);
  const entry: Entry = { window, view, account };
  windows.set(account.id, entry);
  const push = () => {
    if (!window.isDestroyed()) window.webContents.send("browser-state", browserState(entry));
    onChange();
  };
  for (const event of ["did-navigate", "did-navigate-in-page", "did-start-loading", "did-stop-loading"] as const) {
    view.webContents.on(event as any, push);
  }
  window.on("closed", () => {
    if (windows.get(account.id)?.window === window) windows.delete(account.id);
    view.webContents.close();
    onChange();
  });
  void view.webContents.loadURL(url ?? SHORTCUTS[account.platform](account)[0].url).catch(() => {});
}

function browserState({ view, account }: Entry): BrowserState {
  const history = view.webContents.navigationHistory;
  return {
    accountId: account.id, nickname: account.nickname, platform: account.platform, url: view.webContents.getURL(),
    canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), loading: view.webContents.isLoading(),
    shortcuts: SHORTCUTS[account.platform](account),
  };
}

export function browserStateOf(accountId: string): BrowserState | null {
  const entry = windows.get(accountId);
  return entry && !entry.window.isDestroyed() ? browserState(entry) : null;
}

export function browserCommand(accountId: string, command: "back" | "forward" | "reload" | "load", url?: string) {
  const entry = windows.get(accountId);
  if (!entry) return;
  const contents = entry.view.webContents;
  if (command === "back") contents.navigationHistory.goBack();
  else if (command === "forward") contents.navigationHistory.goForward();
  else if (command === "reload") contents.reload();
  else if (url) void contents.loadURL(/^https?:\/\//.test(url) ? url : "https://" + url).catch(() => {});
}

export function closeAccountBrowser(accountId: string) {
  const entry = windows.get(accountId);
  if (entry && !entry.window.isDestroyed()) entry.window.close();
}
