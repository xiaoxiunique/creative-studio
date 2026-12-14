import { join } from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions, WebContentsView } from "electron";
import { electron } from "../shell/electron";
import { preparePartition } from "../shell/partition-session";
import { leavesApp, opensOutside } from "./links";

/// 界面窗口：加载渲染进程的某个路由（#/login、#/browser …），可选在工具栏下面挂一个平台页面（WebContentsView）。

export function loadRoute(window: BrowserWindow, route: string, query: Record<string, string> = {}) {
  const hash = route + (Object.keys(query).length ? "?" + new URLSearchParams(query) : "");
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"), { hash });
  }
}

export function appWindow(options: BrowserWindowConstructorOptions): BrowserWindow {
  const { BrowserWindow, shell } = electron();
  const window = new BrowserWindow({
    ...options,
    webPreferences: { ...options.webPreferences, preload: join(__dirname, "../preload/index.js"), sandbox: false, contextIsolation: true },
  });
  // 窗口标题由主进程定（「添加账号」「抖音 · 全占」），不跟着页面 <title> 变
  if (options.title) window.on("page-title-updated", (event) => event.preventDefault());
  // 对话里的链接、「在平台打开」：用系统浏览器开，App 的页面不能被换掉
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (opensOutside(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (opensOutside(url, contents.getURL())) {
      event.preventDefault();
      void shell.openExternal(url);
    } else if (leavesApp(url, contents.getURL())) {
      event.preventDefault();
    }
  });
  return window;
}

export const TOOLBAR_HEIGHT = 52;
export const FOOTER_HEIGHT = 30;

/** 在窗口里挂一个平台页面，占满工具栏和底栏之间 */
export function attachPageView(window: BrowserWindow, partition: string): WebContentsView {
  preparePartition(partition);
  const { WebContentsView } = electron();
  const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true } });
  const contents = view.webContents;
  contents.on("will-prevent-unload", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void contents.loadURL(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!/^(https?|about|data|blob):/.test(url)) event.preventDefault();
  });
  window.contentView.addChildView(view);
  const layout = () => {
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT - FOOTER_HEIGHT) });
  };
  layout();
  window.on("resize", layout);
  return view;
}
