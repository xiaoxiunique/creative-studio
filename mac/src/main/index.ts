import "./bootstrap";
import { join } from "node:path";
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, powerMonitor, shell, Tray, webContents } from "electron";
import { HEALTH_LABEL, platformInfo, type AppState, type McpConfig, type PlatformId, type Settings, type XianyuItem } from "@shared/types";
import { store } from "./accounts/store";
import { browserCommand, browserStateOf, closeAccountBrowser, listBrowserWindows, openAccountBrowser, setBrowserWindowsListener } from "./accountBrowser";
import { listLeases, prepareQuit, releasePage, setLeaseVisible, setPagesListener, showWorker, workerInfos } from "./browser/pages";
import { registerAmuxIpc } from "./amux";
import { listDebugChromes } from "./chromeImport";
import { registerClipboard } from "./clipboard";
import { accessibilityTrusted, hasUnlockPassword, lockScreen, saveUnlockPassword, unlockScreen } from "./shell/screen-unlock";
import { platformOfUrl } from "./browser/partition";
import { appWindow, loadRoute } from "./browser/windows";
import { dbPath } from "./db";
import { cronInvoke } from "./cron";
import { LidAwake } from "./lidAwake";
import { log } from "./log";
import { sleepControl } from "./shell/lid-awake";
import { openWechatCopy, startWechatCopy, wechatCopyStatus } from "./shell/wechat-copy";
import { ports } from "../ports";
import { login } from "./login";
import { pendingConfirmations, resolveConfirmation, setConfirmationListener } from "./mcp/confirm";
import { mcp } from "./mcp/server";
import { loadSettings, makeToken } from "./settings";
import { applyLink, linkAddress, pushAccount, wireLinkPush } from "./link";
import { checkForUpdates, onUpdateStatus, startUpdater, updateStatus } from "./updater";
import { setXianyuImListener, xianyuIm } from "./platforms/xianyu/im";
import { loadXianyuReplyConfig, saveXianyuReplyConfig } from "./platforms/xianyu/replyConfig";
import { listBpModels, testXianyuBp } from "./platforms/xianyu/bp";
import { delistXianyuItem, listXianyuItems, listXianyuManageItems } from "./platforms/xianyu/items";
import { buildBpSystem, normalizeXianyuReplyConfig } from "@shared/xianyu-reply";
import { summarizeUsage } from "@shared/usage";
import type { RoutineId } from "@shared/routines";
import { routineDetail, routineList } from "./routines";
import { publishFork, readForkSource, rewriteForkCopy, type ForkPublishInput } from "./platforms/xianyu/fork";
import { loadBrokerSettings, saveBrokerSettings } from "./platforms/xianyu/brokerSettings";
import { startBrokerPolling } from "./platforms/xianyu/brokerRuntime";
import { brokerAddCodes, brokerClassify, brokerMarkPaid, brokerOverview, brokerResolve, brokerSetMode, brokerSourceUrl } from "./platforms/xianyu/brokerActions";
import type { SupplyMode } from "@shared/broker";
import type { ForkSource } from "@shared/xianyu-fork";
import { listXianyuLog, xianyuDayStats, type XianyuLogQuery } from "./platforms/xianyu/replyLog";

/// 入口：主窗口 + 菜单栏常驻；关掉主窗口后定时检测和 MCP 继续工作。

// 内嵌浏览器的调试端口：Playwright / Puppeteer / CDP 从这里连（只监听本机）
app.commandLine.appendSwitch("remote-debugging-port", String(loadSettings().cdpPort));
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
// 「微信快捷登录」（视频号、公众号）从网页连 localhost.weixin.qq.com 上的本机微信。Clash 等代理开 TUN + fake-ip 时
// 这个域名会被解析成 198.18.x.x，网页连不到本机微信、续登录失败；直接钉到 127.0.0.1，和 wechatPorts 的探测一致
app.commandLine.appendSwitch("host-resolver-rules", "MAP localhost.weixin.qq.com 127.0.0.1");

if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let trayHasIcon = false;
let quitting = false;

function state(): AppState {
  const calls = mcp.calls();
  return {
    summaries: store.summaries(),
    settings: store.settings,
    lastAutoCheckAt: store.lastAutoCheckAt,
    nextAutoCheckAt: store.nextAutoCheckAt,
    mcp: {
      config: mcp.config, status: mcp.status, baseUrl: mcp.baseUrl, tools: mcp.toolInfos(),
      recentCalls: calls.recent, todayCalls: calls.today, todayFailures: calls.failures, pending: pendingConfirmations(),
    },
    pages: listLeases(),
    workers: workerInfos(),
    browserWindows: listBrowserWindows(),
    xianyuIm: xianyuIm.statuses(),
    cdpUrl: `http://127.0.0.1:${loadSettings().cdpPort}`,
    dbPath: dbPath(),
    linkAddress: linkAddress(),
    update: updateStatus(),
  };
}

let broadcastTimer: NodeJS.Timeout | null = null;

/** 状态变了推给所有界面窗口（合并 100ms 内的多次变化） */
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const snapshot = state();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("state", snapshot);
    }
    updateTray(snapshot);
  }, 100);
}

function showMain(route?: string) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (route) mainWindow.webContents.send("navigate", route);
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  // 模式栏和侧栏透出桌面（vibrancy）：窗口底是透明的，内容区自己铺底色；红绿灯放在模式栏顶上
  mainWindow = appWindow({
    width: 1280, height: 800, minWidth: 1080, minHeight: 680, title: "薯薯桌面版", show: false,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 12, y: 12 },
    vibrancy: "sidebar", visualEffectState: "followWindow", backgroundColor: "#00000000",
  });
  loadRoute(mainWindow, route ?? "/");
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function updateTray(snapshot: AppState) {
  if (!tray) return;
  const attention = snapshot.summaries.filter((s) => s.needsAttention);
  tray.setTitle(trayHasIcon ? (attention.length ? String(attention.length) : "") : (attention.length ? `薯 ${attention.length}` : "薯"));
  const running = snapshot.mcp.status.state === "running";
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `${snapshot.summaries.length} 个账号 · ${attention.length} 个需要处理`, enabled: false },
  ];
  if (attention.length === 0) items.push({ label: "✓ 全部正常", enabled: false });
  for (const summary of attention) {
    const { account } = summary;
    const label = `${platformInfo(account.platform).label} · ${account.nickname}（${HEALTH_LABEL[summary.health]}）`;
    items.push({
      label,
      submenu: [
        summary.health === "error"
          ? { label: "重试检测", click: () => void store.check(account, "manual") }
          : summary.health === "verify"
            ? { label: "打开页面完成验证", click: () => openAccountBrowser(account) }
            : { label: "重新登录", click: () => login.show(account.platform, account) },
        { label: "查看详情", click: () => showMain(`/platform/${account.platform}?account=${encodeURIComponent(account.id)}`) },
      ],
    });
  }
  items.push(
    { type: "separator" },
    { label: running ? `MCP 运行中 · 今日 ${snapshot.mcp.todayCalls} 次调用` : "MCP 未运行", enabled: false },
    { label: "全部检测", click: () => void store.checkAll(null, "manual") },
    { label: "打开主窗口", click: () => showMain() },
    { type: "separator" },
    { label: "退出", click: () => { quitting = true; prepareQuit(); app.quit(); } },
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function registerIpc() {
  const handle = (channel: string, fn: (...args: any[]) => unknown) => ipcMain.handle(channel, (_event, ...args) => fn(...args));
  handle("state:get", () => state());
  // 模式栏左下角的资源占用：所有进程的 CPU / 内存，网页进程按网站认
  handle("app:usage", () => summarizeUsage(
    app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, cpu: m.cpu.percentCPUUsage, memoryKB: m.memory.workingSetSize })),
    webContents.getAllWebContents().filter((w) => !w.isDestroyed()).map((w) => ({ pid: w.getOSProcessId(), url: w.getURL() })),
  ));
  handle("account:check", async (id: string) => {
    const account = store.account(id);
    if (account) await store.check(account, "manual");
  });
  handle("account:checkAll", (platform: PlatformId | null) => store.checkAll(platform, "manual").then(() => undefined));
  handle("account:remove", (id: string) => store.remove(id));
  handle("account:autoRenew", (id: string, on: boolean) => store.setAutoRenew(id, on === true));
  handle("account:loginWechat", (id: string, wechat: string) => { store.setLoginWechat(id, String(wechat ?? "")); });
  handle("account:metricHistory", (id: string) => store.metricHistory(id));
  // url 可选：创作模式里打开已发布的帖子（仅自己可见的帖子只有这个账号登录着才看得到；账号不在了就用系统浏览器）。
  // 带了 url 就只认 http(s) 且属于这个账号的平台（账号不在了：属于任一平台）的链接，不合格什么也不做
  handle("account:openPage", (id: string, url?: string) => {
    const account = store.account(id);
    if (url === undefined) {
      if (account) openAccountBrowser(account);
      return;
    }
    const platform = platformOfUrl(String(url));
    if (!platform) return;
    if (account) {
      if (platform === account.platform) openAccountBrowser(account, url);
    } else void shell.openExternal(url);
  });
  handle("login:open", (platform: PlatformId, reloginId: string | null) => login.show(platform, reloginId ? store.account(reloginId) : null));
  handle("login:state", () => login.getState());
  handle("login:select", (platform: string) => login.select(platform));
  handle("login:mode", (mode: "web" | "paste" | "chrome") => login.setMode(mode));
  handle("login:chromes", () => listDebugChromes());
  handle("login:importChrome", (port: number) => login.importFromChrome(port));
  handle("login:paste", (text: string) => login.paste(text));
  handle("login:xiaomifengSendCode", (phone: string) => login.sendXiaomifengCode(phone));
  handle("login:xiaomifengLogin", (phone: string, code: string) => login.loginXiaomifeng(phone, code));
  handle("login:reload", () => login.reload());
  handle("browser:state", (id: string) => browserStateOf(id));
  handle("browser:command", (id: string, command: "back" | "forward" | "reload" | "load", url?: string) => browserCommand(id, command, url));
  handle("settings:update", (settings: Settings) => {
    store.updateSettings(settings);
    syncLidAwake();
  });
  // 另一台电脑：改了接收端设置立刻按新设置开 / 关；手动把一个账号的登录推过去
  handle("link:apply", (settings: Settings) => {
    store.updateSettings(settings);
    applyLink();
  });
  handle("link:newToken", () => makeToken());
  handle("link:push", async (id: string) => {
    const account = store.account(id);
    if (!account) return { ok: false, error: "没有这个账号" };
    try {
      const ok = await pushAccount(account);
      // 没成的 pushAccount 自己发了通知
      if (ok) ports().system.notify(`视频号 · ${account.nickname}`, "登录已同步到另一台电脑");
      return { ok };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  handle("update:check", () => checkForUpdates());
  handle("mcp:apply", (config: McpConfig) => mcp.apply(config));
  handle("mcp:restart", () => mcp.restart());
  handle("mcp:regenerateToken", () => mcp.apply({ ...mcp.config, token: makeToken() }));
  handle("confirm:resolve", (id: string, allow: boolean) => resolveConfirmation(id, allow));
  handle("page:release", (pageId: string) => releasePage(pageId));
  handle("page:show", (pageId: string, visible: boolean) => setLeaseVisible(pageId, visible));
  handle("worker:show", (accountId: string, visible: boolean) => showWorker(accountId, visible));
  handle("browser:close", (accountId: string) => closeAccountBrowser(accountId));
  // 闲鱼客服 IM：窗口、注入、自动回复规则、LLM 口子
  handle("xianyuIm:open", (id: string) => xianyuIm.open(id));
  handle("xianyuIm:close", (id: string) => xianyuIm.close(id));
  handle("xianyuIm:hide", (id: string) => xianyuIm.hide(id));
  handle("xianyuIm:status", (id: string) => xianyuIm.statusOf(id));
  handle("xianyuIm:reload", (id: string) => xianyuIm.reload(id));
  handle("xianyuIm:inject", (id: string) => xianyuIm.inject(id));
  handle("xianyuIm:send", (id: string, text: string) => xianyuIm.sendText(id, text));
  handle("xianyuIm:config", (id: string) => loadXianyuReplyConfig(id));
  handle("xianyuFork:read", (id: string, text: string) => {
    const account = store.account(id);
    if (!account) throw new Error("没有这个账号");
    return readForkSource(account, String(text ?? ""));
  });
  handle("xianyuFork:publish", (id: string, input: ForkPublishInput) => {
    const account = store.account(id);
    if (!account) throw new Error("没有这个账号");
    return publishFork(account, input);
  });
  handle("xianyuFork:rewrite", (id: string, source: ForkSource) => {
    const account = store.account(id);
    if (!account) throw new Error("没有这个账号");
    return rewriteForkCopy(account, source);
  });
  handle("xianyuBroker:overview", (id: string) => brokerOverview(id));
  handle("xianyuBroker:setMode", (myItemId: string, skuKey: string, mode: SupplyMode, content: string | null) => brokerSetMode(myItemId, skuKey, mode, content));
  handle("xianyuBroker:addCodes", (myItemId: string, skuKey: string, text: string) => brokerAddCodes(myItemId, skuKey, String(text ?? "")));
  handle("xianyuBroker:markPaid", (orderId: string) => brokerMarkPaid(orderId));
  handle("xianyuBroker:classify", (orderId: string, choice: "reusable" | "once" | "unsure") => brokerClassify(orderId, choice));
  handle("xianyuBroker:resolve", (orderId: string) => brokerResolve(orderId));
  // 去付款：在买货用的号（没设就是卖货号自己）的浏览器里打开原商品页
  handle("xianyuBroker:openSource", (id: string, orderId: string) => {
    const account = store.account(loadBrokerSettings(id).buyerAccountId ?? id);
    if (!account) throw new Error("没有买货用的号");
    openAccountBrowser(account, brokerSourceUrl(orderId));
  });
  handle("xianyuBroker:settings", (id: string) => loadBrokerSettings(id));
  handle("xianyuBroker:saveSettings", (id: string, value: unknown) => saveBrokerSettings(id, value));
  handle("routine:list", () => routineList());
  handle("routine:detail", (id: RoutineId) => routineDetail(id));
  handle("xianyuIm:log", (id: string, query?: XianyuLogQuery) => listXianyuLog(id, query ?? {}));
  handle("xianyuIm:stats", (id: string) => xianyuDayStats(id, new Date().setHours(0, 0, 0, 0)));
  handle("xianyuIm:saveConfig", (id: string, config: unknown) => {
    const saved = saveXianyuReplyConfig(id, config);
    xianyuIm.reloadConfig(id);
    if (saved.enabled) xianyuIm.startEnabled(id);
    return saved;
  });
  handle("xianyuIm:testBp", (config: unknown, itemId: string) => {
    const bp = normalizeXianyuReplyConfig({ bp: config }).bp;
    return testXianyuBp(bp, buildBpSystem(bp, itemId));
  });
  handle("xianyuIm:items", (id: string, refresh?: boolean) => listXianyuItems(id, refresh === true));
  handle("xianyuIm:manageItems", (id: string, refresh?: boolean) => listXianyuManageItems(id, refresh === true));
  handle("xianyuIm:delist", async (id: string, item: XianyuItem) => {
    const account = store.account(id);
    if (!account || account.platform !== "xianyu") throw new Error("没有这个闲鱼账号");
    await delistXianyuItem(id, account, item);
    return true;
  });
  handle("xianyuIm:bpModels", () => listBpModels());
  handle("shell:copy", (text: string) => clipboard.writeText(text));
  handle("shell:revealDb", () => shell.showItemInFolder(dbPath()));
  handle("logs:recent", () => log.recent());
  // 定时模式：CronBox 的任务和运行记录
  handle("cron:invoke", (command: string, args?: Record<string, unknown>) => cronInvoke(command, args));
  // 设置页「锁屏自动解锁」
  const unlockStatus = () => ({ saved: hasUnlockPassword(), trusted: accessibilityTrusted() });
  handle("screenUnlock:status", unlockStatus);
  handle("screenUnlock:save", (password: string | null) => {
    saveUnlockPassword(password);
    syncLidAwake();
    return unlockStatus();
  });
  handle("screenUnlock:requestAccess", () => {
    accessibilityTrusted(true);
    void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
  });
  // 锁屏，等锁屏界面出来，再用存的密码解开
  handle("screenUnlock:test", async () => {
    try {
      await lockScreen();
      await new Promise((r) => setTimeout(r, 3000));
      await unlockScreen();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // 设置页「微信副本」：和原来的微信同时开着登家人的号
  handle("wechatCopy:status", wechatCopyStatus);
  handle("wechatCopy:build", startWechatCopy);
  handle("wechatCopy:open", openWechatCopy);
  registerAmuxIpc();
  registerClipboard();
}

// 合盖不休眠：启动、插拔电、改设置时对一遍，再每 5 分钟对一遍（系统会自己改回可休眠）
const lidAwake = new LidAwake(sleepControl);
function syncLidAwake() {
  lidAwake.sync(loadSettings().lidAwake).catch((error) => log.error("LidAwake", `合盖不休眠没设上：${error instanceof Error ? error.message : String(error)}`));
}

app.on("second-instance", () => showMain());
app.on("activate", () => showMain());
// 关掉主窗口后留在菜单栏
app.on("window-all-closed", () => {
  if (quitting) app.quit();
});
app.on("before-quit", () => {
  quitting = true;
  xianyuIm.closeAll();
  prepareQuit();
});

app.whenReady().then(() => {
  // 界面元素对辅助功能可见（VoiceOver、Open Computer Use 测试）
  app.setAccessibilitySupportEnabled(true);
  registerIpc();
  store.on("changed", broadcast);
  mcp.onChange(broadcast);
  setConfirmationListener(broadcast);
  setPagesListener(broadcast);
  setBrowserWindowsListener(broadcast);
  setXianyuImListener(broadcast);
  xianyuIm.startEnabled();
  startBrokerPolling();
  const dockIcon = nativeImage.createFromPath(join(app.getAppPath(), "resources/icon.png"));
  if (!dockIcon.isEmpty()) app.dock?.setIcon(dockIcon);
  const trayIcon = nativeImage.createFromPath(join(app.getAppPath(), "resources/trayTemplate.png"));
  if (!trayIcon.isEmpty()) {
    trayIcon.setTemplateImage(true);
    trayHasIcon = true;
    tray = new Tray(trayIcon);
  } else {
    tray = new Tray(nativeImage.createEmpty());
  }
  tray.setToolTip("薯薯桌面版");
  updateTray(state());
  mcp.start();
  store.startScheduler();
  applyLink();
  wireLinkPush();
  syncLidAwake();
  powerMonitor.on("on-ac", syncLidAwake);
  powerMonitor.on("on-battery", syncLidAwake);
  setInterval(syncLidAwake, 5 * 60_000);
  onUpdateStatus(broadcast);
  startUpdater(() => store.busy() || mcp.busy() || login.getState() !== null)
    .catch((error) => log.error("Update", `自动更新没启动：${error instanceof Error ? error.message : String(error)}`));
  showMain();
  log.info("App", `启动，数据库 ${dbPath()}，调试端口 ${loadSettings().cdpPort}`);
});
