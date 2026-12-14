import { join } from "node:path";
import type { BrowserWindow, WebContentsView } from "electron";
import type { Account, XianyuImEvent, XianyuImStatus, XianyuLogKind, XianyuReplyConfig } from "@shared/types";
import { XianyuReplyGuard, buildBpSystem, hasItemProfile, planXianyuReply, type XianyuReplyPlan } from "@shared/xianyu-reply";
import { store } from "../../accounts/store";
import { appWindow, attachPageView, loadRoute } from "../../browser/windows";
import { log } from "../../log";
import { XIANYU_IM_INJECT } from "./imInject";
import { kvGet, kvSet } from "../../db";
import { electron } from "../../shell/electron";
import { createHash } from "node:crypto";
import { bpMessage, chatKey, type ChatLine } from "@shared/xianyu-context";
import { XianyuBpEngine } from "./bp";
import { loadXianyuReplyConfig } from "./replyConfig";
import { buyerOf, recordXianyuLog } from "./replyLog";
import { conversationRole, shouldAutoReply, type ChatLineView } from "@shared/broker";
import { brokerSourceItemIds } from "./brokerStore";
import { fillItemProfile } from "./fork";

/// 闲鱼客服 IM：用账号自己的浏览器分区加载官方 IM 页面（登录态共用，不需要再登录），
/// 注入桥后轮询页面里的新买家消息；规则命中就自动回复，没命中且开了 LLM 就走 LLM 口子。
/// 页面只显示正打开的会话：开着自动回复、手上没有排队的回复时，隔几秒点开一个有未读的会话。
/// 回复发出前核对会话还是不是那个买家（不会发错人）；XianyuReplyGuard 挡住回声和刷屏。
/// 规则答不上来的交给 bp（bp.ts）：同一个买家同时只问一次，答的时候新来的话攒着，答完合在一起再问。
/// 问 bp 时带上页面上它还没看过的聊天（规则回的、手动回的）；「bp 看到哪了」记在 kv，重启后接得上。
/// 资料里没有的 bp 不回（[问卖家]）：弹通知叫卖家来回，买家那边只先回一句「稍等」（30 分钟一次）。
/// 卖家在某个会话里亲自回了话，这个会话自动回复停 30 分钟，免得两边一起说。
/// 可以在后台跑：开着自动回复的账号，薯薯启动时就隐藏打开；点窗口的关闭按钮只是隐藏，
/// 「停止」（close）或退出薯薯才真关。页面关了后台节流，隐藏着也照常扫消息。

const STATE_EVERY_MS = 2000;
const SWITCH_GAP_MS = 4000;
/** 没登录时多久兜底刷新一次页面（重新登录后一般等不到这么久，见 refreshState） */
const LOGGED_OUT_RELOAD_MS = 10 * 60_000;
/** 页面刚加载时页头会先显示一下「登录」，连续这么久都是才算真没登录 */
const LOGGED_OUT_GRACE_MS = 15_000;
const LOGGED_OUT_ERROR = "闲鱼网页没登录（登录失效了），收不到消息，自动回复停了：先重新登录这个号";

/** bp 答不上来、等卖家来回时先回买家的一句 */
const STALL_TEXT = "稍等，我看下";

const IM_URL = (account: Account) => `https://www.goofish.com/im?appEntrance=web&id=${encodeURIComponent(account.uid)}`;

interface Entry {
  account: Account;
  window: BrowserWindow;
  view: WebContentsView;
  timer: NodeJS.Timeout;
  injected: boolean;
  polling: boolean;
  /** 真要关（停止 / 退出），关闭按钮不再只是隐藏 */
  stopping: boolean;
  closed: boolean;
  status: XianyuImStatus;
  firstSessions: Set<string>;
  /** 自动读过商品描述当资料的商品（读失败也记，别每条消息都去读） */
  profileTried: Set<string>;
  /** 每个买家：bp 正在答时攒下的消息（带页面上它前面的聊天） */
  bpQueue: Map<string, { text: string; context: ChatLine[]; itemId: string; peerId: string }[]>;
  bpBusy: Set<string>;
  recentRules: Map<string, Map<string, number>>;
  guard: XianyuReplyGuard;
  config: XianyuReplyConfig;
  stateAt: number;
  switchAt: number;
  /** 最近一次页面 state() 成功的时间；连续读不到就自动重载 */
  lastOkAt: number;
  /** 连续读不到 state() 的次数 */
  stateFailures: number;
  /** 页面报 navigator.onLine = false；恢复后重载一次 */
  offline: boolean;
  /** 发现没登录的时间；之后有新的登录成功记录就刷新页面 */
  loggedOutAt: number | null;
  /** 页面上第一次看到「登录」的时间（还在宽限期里） */
  loggedOutSeenAt: number | null;
  reloadAt: number;
  /** seller：卖货号（自动回复）；buyer：买货专用号（中介找原卖家用，不自动回复、不点未读） */
  role: "seller" | "buyer";
  /** 中介在用这个窗口（开原卖家会话、读消息）：到这个时间前不自动点未读，免得切走 */
  holdUntil: number;
}

/** 中介听「我是买家」那边的消息（原卖家说的话、发来的货） */
export type BuyerSideListener = (accountId: string, event: XianyuImEvent) => void;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

let listener: () => void = () => {};

export function setXianyuImListener(fn: () => void) {
  listener = fn;
}

const notify = () => listener();

/** bp 在这个买家的聊天里看到的最后一句（chatKey） */
const bpSeenKey = (accountId: string, session: string) =>
  `xianyu_bp_seen:${accountId}:${createHash("sha1").update(session).digest("hex").slice(0, 16)}`;

let bpEngine: XianyuBpEngine | null = null;
const engine = () => {
  bpEngine ??= new XianyuBpEngine({
    dataDir: join(electron().app.getPath("userData"), "xianyu-bp"),
    store: { get: (key) => kvGet<string>(key), set: (key, value) => kvSet(key, value) },
  });
  return bpEngine;
};

class XianyuImController {
  private entries = new Map<string, Entry>();
  /** prevent-app-suspension：有客服窗口开着时别让系统把 App 挂起 */
  private blockerId: number | null = null;

  /** 打开（或调出）客服窗口；show = false 时只在后台跑，不显示 */
  private buyerSide: BuyerSideListener[] = [];
  private relay: ((accountId: string, buyer: { session: string; itemId: string; peerId: string }, text: string) => Promise<boolean>) | null = null;

  /** 中介：bp 答不上来时先问它要不要转问原卖家（返回 true 就是转问了） */
  setRelayHandler(handler: (accountId: string, buyer: { session: string; itemId: string; peerId: string }, text: string) => Promise<boolean>): void {
    this.relay = handler;
  }

  onBuyerSide(listener: BuyerSideListener): void {
    this.buyerSide.push(listener);
  }

  open(accountId: string, { show = true, role = "seller" }: { show?: boolean; role?: "seller" | "buyer" } = {}): XianyuImStatus {
    const existing = this.entries.get(accountId);
    if (existing && !existing.window.isDestroyed()) {
      if (show) {
        existing.window.show();
        existing.window.focus();
      }
      return existing.status;
    }
    const account = store.account(accountId);
    if (!account) throw new Error("没有这个账号");
    if (account.platform !== "xianyu") throw new Error("这个账号不是闲鱼");

    const window = appWindow({
      width: 1280, height: 860, title: `闲鱼客服 · ${account.nickname}`, show: false,
    });
    loadRoute(window, "/im", { account: account.id });
    if (show) window.once("ready-to-show", () => window.show());
    const view = attachPageView(window, account.partition);
    // 隐藏着也要按时扫消息、收页面推送
    view.webContents.setBackgroundThrottling(false);
    const entry: Entry = {
      account, window, view,
      timer: setInterval(() => void this.poll(entry), 1000),
      injected: false, polling: false, stopping: false, closed: false,
      status: {
        accountId: account.id, open: true, visible: show, url: "", injected: false,
        lastMessageAt: null, lastReplyAt: null, lastError: null, inbound: 0, outbound: 0,
        conversation: "", unread: 0, pending: 0, missingItems: [], loggedOut: false,
      },
      firstSessions: new Set(),
      profileTried: new Set(),
      bpQueue: new Map(),
      bpBusy: new Set(),
      recentRules: new Map(),
      guard: new XianyuReplyGuard(),
      config: loadXianyuReplyConfig(account.id),
      stateAt: 0,
      switchAt: 0,
      lastOkAt: 0,
      stateFailures: 0,
      offline: false,
      loggedOutAt: null,
      loggedOutSeenAt: null,
      reloadAt: Date.now(),
      role,
      holdUntil: 0,
    };
    this.entries.set(account.id, entry);
    this.syncAwake();

    const reinject = () => {
      entry.injected = false;
      void this.ensureInjected(entry);
    };
    for (const event of ["dom-ready", "did-finish-load", "did-navigate", "did-navigate-in-page"] as const) {
      view.webContents.on(event as any, reinject);
    }
    view.webContents.on("render-process-gone", (_event, details) => {
      entry.status.lastError = `页面进程退出：${details.reason}`;
      entry.injected = false;
      notify();
      this.retryLater(entry, `渲染进程退出（${details.reason}）`, 1000);
    });
    // 页面卡住 / 加载失败：和闲管家一样自动拉回来，不让客服窗口静默掉线
    view.webContents.on("unresponsive", () => this.retryLater(entry, "页面无响应", 1000));
    view.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3 = ERR_ABORTED，用户/页面自己跳转
      this.retryLater(entry, `页面加载失败（${code} ${description}）`, 3000);
    });

    window.on("close", (event) => {
      if (entry.stopping) return;
      event.preventDefault();
      window.hide();
    });
    window.on("show", () => { entry.status.visible = true; notify(); });
    window.on("hide", () => { entry.status.visible = false; notify(); });
    window.on("closed", () => {
      entry.closed = true;
      clearInterval(entry.timer);
      if (this.entries.get(account.id) === entry) this.entries.delete(account.id);
      if (!view.webContents.isDestroyed()) view.webContents.close();
      this.syncAwake();
      log.info("XianyuIM", `${account.id} 客服窗口关闭`);
      notify();
    });
    void view.webContents.loadURL(IM_URL(account)).catch((error) => {
      entry.status.lastError = `页面打开失败：${messageOf(error)}`;
      notify();
    });
    log.info("XianyuIM", `${account.id} 打开客服窗口${show ? "" : "（后台）"}`);
    notify();
    return entry.status;
  }

  /** 停止：真关掉窗口和页面，自动回复跟着停 */
  close(accountId: string): boolean {
    const entry = this.entries.get(accountId);
    if (!entry || entry.window.isDestroyed()) return false;
    entry.stopping = true;
    entry.window.close();
    bpEngine?.resetAccount(accountId);
    return true;
  }

  /** 收到后台，接着自动回复 */
  hide(accountId: string): boolean {
    const entry = this.entries.get(accountId);
    if (!entry || entry.window.isDestroyed()) return false;
    entry.window.hide();
    return true;
  }

  closeAll(): void {
    for (const entry of [...this.entries.values()]) {
      entry.stopping = true;
      if (!entry.window.isDestroyed()) entry.window.close();
    }
    this.syncAwake();
    bpEngine?.closeAll();
  }

  /** 开着自动回复的闲鱼账号在后台打开（薯薯启动时、保存设置后） */
  startEnabled(accountId?: string): void {
    for (const account of store.accounts()) {
      if (account.platform !== "xianyu" || (accountId && account.id !== accountId)) continue;
      if (this.entries.has(account.id) || !loadXianyuReplyConfig(account.id).enabled) continue;
      try {
        this.open(account.id, { show: false });
      } catch (error) {
        log.error("XianyuIM", `${account.id} 后台打开失败：${messageOf(error)}`);
      }
    }
  }

  reload(accountId: string): boolean {
    const entry = this.entries.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) return false;
    entry.injected = false;
    entry.reloadAt = Date.now();
    entry.lastOkAt = Date.now();
    entry.stateFailures = 0;
    entry.offline = false;
    entry.view.webContents.reload();
    return true;
  }

  /** 页面崩溃 / 卡死 / 加载失败：等一会儿重载；短时间内不重复排 */
  private retryLater(entry: Entry, reason: string, delayMs: number): void {
    const now = Date.now();
    if (now - entry.reloadAt < 5000) return;
    entry.reloadAt = now;
    entry.status.lastError = reason;
    log.error("XianyuIM", `${entry.account.id} ${reason}，${delayMs}ms 后刷新页面`);
    notify();
    setTimeout(() => {
      if (!entry.closed && !entry.window.isDestroyed()) this.reload(entry.account.id);
    }, delayMs);
  }

  /** 页面桥连续读不到 / 超时：自动重载，别让客服窗口静默掉线 */
  private watchdog(entry: Entry, now: number, reason: string): void {
    entry.stateFailures += 1;
    if (entry.stateFailures < 3 && (!entry.lastOkAt || now - entry.lastOkAt < 30_000)) return;
    entry.stateFailures = 0;
    entry.lastOkAt = now;
    this.retryLater(entry, `客服页${reason}`, 1000);
  }

  /** 有客服窗口开着时阻止 App 被系统挂起；和闲管家一样后台常驻 */
  private syncAwake(): void {
    const { powerSaveBlocker } = electron();
    if (this.entries.size > 0 && this.blockerId === null) {
      try {
        this.blockerId = powerSaveBlocker.start("prevent-app-suspension");
        log.info("XianyuIM", "有客服窗口，阻止 App 挂起");
      } catch (error) {
        log.error("XianyuIM", `没法阻止 App 挂起：${messageOf(error)}`);
      }
    } else if (this.entries.size === 0 && this.blockerId !== null) {
      try { powerSaveBlocker.stop(this.blockerId); } catch { /* 已经停了 */ }
      this.blockerId = null;
      log.info("XianyuIM", "客服窗口都关了，恢复 App 挂起");
    }
  }

  async inject(accountId: string): Promise<boolean> {
    const entry = this.entries.get(accountId);
    if (!entry) return false;
    await this.ensureInjected(entry);
    return entry.injected;
  }

  async sendText(accountId: string, text: string): Promise<boolean> {
    const entry = this.entries.get(accountId);
    if (!entry) throw new Error("客服窗口没有打开");
    return (await this.send(entry, text)).ok;
  }

  statusOf(accountId: string): XianyuImStatus | null {
    const entry = this.entries.get(accountId);
    return entry && !entry.window.isDestroyed() ? { ...entry.status, open: true } : null;
  }

  statuses(): XianyuImStatus[] {
    return [...this.entries.values()]
      .filter((entry) => !entry.window.isDestroyed())
      .map((entry) => ({ ...entry.status, open: true }));
  }

  private async ensureInjected(entry: Entry): Promise<void> {
    if (entry.closed || entry.view.webContents.isDestroyed()) return;
    try {
      const result = await entry.view.webContents.executeJavaScript(XIANYU_IM_INJECT, true) as { version?: number };
      entry.injected = Boolean(result?.version);
      entry.status.injected = entry.injected;
      if (entry.injected) entry.status.lastError = null;
    } catch (error) {
      entry.injected = false;
      entry.status.injected = false;
      entry.status.lastError = `注入失败：${messageOf(error)}`;
    }
    notify();
  }

  /** 设置保存后立刻生效（不用重开窗口） */
  reloadConfig(accountId: string): void {
    const entry = this.entries.get(accountId);
    if (entry) {
      entry.config = loadXianyuReplyConfig(accountId);
      entry.status.missingItems = entry.status.missingItems.filter((id) => !hasItemProfile(entry.config.bp, id));
    }
    // 客服资料 / 模型可能改了：下一句按新设置起 bp（会话照样接上）
    bpEngine?.resetAccount(accountId);
  }

  private async poll(entry: Entry): Promise<void> {
    if (entry.closed || entry.polling || entry.view.webContents.isDestroyed()) return;
    entry.polling = true;
    try {
      if (!entry.injected) await this.ensureInjected(entry);
      const events = await this.page<XianyuImEvent[]>(entry, "drain()", []);
      if (Array.isArray(events)) {
        for (const event of events) void this.handle(entry, event);
      }
      const now = Date.now();
      if (now - entry.stateAt >= STATE_EVERY_MS) {
        entry.stateAt = now;
        await this.refreshState(entry, now);
      }
    } catch (error) {
      entry.status.lastError = `读取消息失败：${messageOf(error)}`;
      this.watchdog(entry, Date.now(), "读消息失败");
      notify();
    } finally {
      entry.polling = false;
    }
  }

  /** 读页面状态；开着自动回复、没有排队的回复时，点开一个有未读的会话 */
  private async refreshState(entry: Entry, now: number): Promise<void> {
    const state = await this.page<{ conversation?: string; unread?: number; loggedOut?: boolean; online?: boolean } | null>(entry, "state()", null);
    if (!state) {
      if (!entry.view.webContents.isLoading()) this.watchdog(entry, now, "读不到状态");
      return;
    }
    entry.lastOkAt = now;
    entry.stateFailures = 0;
    if (state.online === false) {
      entry.offline = true;
      entry.status.lastError = "网络离线，等恢复";
      notify();
      return;
    }
    if (entry.offline) {
      entry.offline = false;
      this.reload(entry.account.id);
      return;
    }
    if (this.watchLogin(entry, state.loggedOut === true, now)) return;
    const url = entry.view.webContents.getURL();
    const conversation = state?.conversation ?? "";
    const unread = state?.unread ?? 0;
    if (url !== entry.status.url || conversation !== entry.status.conversation || unread !== entry.status.unread) {
      entry.status.url = url;
      entry.status.conversation = conversation;
      entry.status.unread = unread;
      notify();
    }
    if (entry.role === "buyer" || now < entry.holdUntil || !entry.config.enabled || unread === 0 || entry.status.pending > 0 || now - entry.switchAt < SWITCH_GAP_MS) return;
    const opened = await this.page<{ opened?: boolean; title?: string } | null>(entry, "openUnread()", null);
    if (opened?.opened) {
      entry.switchAt = now;
      log.info("XianyuIM", `${entry.account.id} 点开未读会话：${opened.title ?? ""}`);
    }
  }

  /**
   * 客服页没登录时：标红提示，等重新登录。账号有了比「发现没登录」更晚的登录成功记录（本机重新登录、
   * 另一台电脑同步）就马上刷新页面；没有就每 10 分钟兜底刷新一次。返回 true 表示这次别再干别的。
   */
  private watchLogin(entry: Entry, loggedOut: boolean, now: number): boolean {
    if (!loggedOut) {
      entry.loggedOutSeenAt = null;
      if (entry.status.loggedOut) {
        entry.status.loggedOut = false;
        entry.loggedOutAt = null;
        if (entry.status.lastError === LOGGED_OUT_ERROR) entry.status.lastError = null;
        log.info("XianyuIM", `${entry.account.id} 客服页登录恢复了`);
        notify();
      }
      return false;
    }
    entry.loggedOutSeenAt ??= now;
    if (now - entry.loggedOutSeenAt < LOGGED_OUT_GRACE_MS) return false;
    if (!entry.status.loggedOut) {
      entry.status.loggedOut = true;
      entry.loggedOutAt = now;
      entry.status.lastError = LOGGED_OUT_ERROR;
      log.error("XianyuIM", `${entry.account.id} 客服页没登录，自动回复停了`);
      notify();
    }
    const latest = store.summary(entry.account.id)?.checks[0];
    const relogged = latest?.result === "ok" && latest.checkedAt > (entry.loggedOutAt ?? now);
    if (relogged || now - entry.reloadAt > LOGGED_OUT_RELOAD_MS) {
      entry.reloadAt = now;
      entry.loggedOutAt = now;
      log.info("XianyuIM", `${entry.account.id} ${relogged ? "重新登录了，" : ""}刷新客服页`);
      this.reload(entry.account.id);
    }
    return true;
  }

  /** 调页面桥上的方法；桥不在（页面刚刷新）就返回 fallback */
  private async page<T>(entry: Entry, call: string, fallback: T): Promise<T> {
    const name = call.slice(0, call.indexOf("("));
    return await entry.view.webContents.executeJavaScript(
      `window.__shushuXianyuIM && typeof window.__shushuXianyuIM.${name} === "function" ? window.__shushuXianyuIM.${call} : ${JSON.stringify(fallback)}`,
      true,
    ) as T;
  }

  private async handle(entry: Entry, event: XianyuImEvent): Promise<void> {
    if (!event || !event.text) return;
    const now = Date.now();
    const session = event.sessionKey || "default";
    // 买货号的所有会话、卖货号里「我是买家」的会话：是原卖家在说话，交给中介，不自动回复
    const role = entry.role === "buyer" ? "buyer" : conversationRole(event.itemId, brokerSourceItemIds());
    if (!shouldAutoReply(role)) {
      for (const listener of this.buyerSide) listener(entry.account.id, event);
      return;
    }
    if (event.direction === "out") {
      // 页面上出现了我方的话，又不是自动回复刚发的：卖家自己回的，这个会话先让开
      if (!entry.guard.isEcho(session, event.text, now)) {
        entry.guard.noteManual(session, now);
        entry.bpQueue.delete(session);
        this.record(entry, session, "manual", event.text);
        log.info("XianyuIM", `${entry.account.id} 你在「${buyerOf(session)}」里亲自回了，这个会话自动回复停 30 分钟`);
      }
      return;
    }
    entry.status.inbound += 1;
    entry.status.lastMessageAt = now;
    const config = entry.config;
    if (entry.guard.isEcho(session, event.text, now)) {
      log.info("XianyuIM", `${entry.account.id} 忽略回声（自己刚发过的话）：${event.text.slice(0, 40)}`);
      return;
    }
    this.record(entry, session, event.system ? "system" : "buyer", event.text);
    if (!config.enabled) {
      notify();
      return;
    }
    if (entry.guard.isPaused(session, now)) {
      log.info("XianyuIM", `${entry.account.id} 你在亲自回「${buyerOf(session)}」，不自动回：${event.text.slice(0, 40)}`);
      notify();
      return;
    }

    // 开了 bp，买家问的商品没写资料：先拿商品自己的标题、描述、规格当资料；读不到才记下来，界面上提醒去补
    if (config.bp.enabled && event.itemId && !hasItemProfile(config.bp, event.itemId) && !entry.profileTried.has(event.itemId)) {
      entry.profileTried.add(event.itemId);
      try {
        if (await fillItemProfile(entry.account, event.itemId)) {
          this.reloadConfig(entry.account.id);
          log.info("XianyuIM", `${entry.account.id} 商品 ${event.itemId} 没写资料，用商品描述填上了`);
        }
      } catch (error) {
        log.error("XianyuIM", `${entry.account.id} 读商品 ${event.itemId} 的描述失败：${messageOf(error)}`);
      }
    }
    if (config.bp.enabled && event.itemId && !hasItemProfile(entry.config.bp, event.itemId) && !entry.status.missingItems.includes(event.itemId)) {
      entry.status.missingItems = [...entry.status.missingItems, event.itemId].slice(-20);
      log.info("XianyuIM", `${entry.account.id} 商品 ${event.itemId} 没写资料，不交给 bp`);
    }

    const first = event.first === true && !entry.firstSessions.has(session);
    entry.firstSessions.add(session);
    const recent = entry.recentRules.get(session) ?? new Map<string, number>();
    entry.recentRules.set(session, recent);
    const recentIds = new Set(
      [...recent.entries()]
        .filter(([, at]) => now - at < config.sameReplyIntervalMs)
        .map(([id]) => id),
    );
    const plan = planXianyuReply(entry.config, event, {
      now: new Date(now), isFirstMessage: first, isSystem: event.system === true, recentRuleIds: recentIds,
    });
    plan.replies.forEach((match, index) => {
      recent.set(match.rule.id, now);
      this.schedule(entry, session, match.text, config.delaySec * 1000 + index * 1200, "rule", { itemId: event.itemId ?? "", peerId: event.peerId ?? "" });
    });
    notify();
    if (!plan.askBp) return;
    const queue = entry.bpQueue.get(session) ?? [];
    queue.push({ text: event.text, context: event.context ?? [], itemId: event.itemId ?? "", peerId: event.peerId ?? "" });
    entry.bpQueue.set(session, queue);
    if (!entry.bpBusy.has(session)) void this.drainBp(entry, session, plan.bpFallback);
  }

  /** 把这个买家攒下的话合在一起问 bp，答完再看有没有新攒的 */
  private async drainBp(entry: Entry, session: string, fallback: XianyuReplyPlan["bpFallback"]): Promise<void> {
    entry.bpBusy.add(session);
    entry.status.pending += 1;
    notify();
    try {
      while (!entry.closed) {
        const messages = entry.bpQueue.get(session) ?? [];
        if (messages.length === 0) break;
        entry.bpQueue.set(session, []);
        const config = entry.config;
        const seenKey = bpSeenKey(entry.account.id, session);
        const asks = messages.map((item) => item.text);
        const { message, seen } = bpMessage(messages[0].context, kvGet<string>(seenKey), asks);
        const itemId = messages[0].itemId;
        const answer = hasItemProfile(config.bp, itemId)
          ? await engine().ask(entry.account.id, session, message, config.bp, buildBpSystem(config.bp, itemId))
          : { ok: false as const, error: "这个商品还没写资料" };
        if (entry.closed) break;
        if (entry.guard.isPaused(session, Date.now())) {
          log.info("XianyuIM", `${entry.account.id} bp 答完时你已经亲自回了「${buyerOf(session)}」，bp 这句不发`);
          if (answer.ok && answer.text) this.record(entry, session, "dropped", answer.text, "你已经亲自回了");
          break;
        }
        if (answer.ok && answer.askSeller) {
          kvSet(seenKey, seen);
          await this.askSeller(entry, session, asks, itemId, messages[0].peerId);
        } else if (answer.ok && answer.text) {
          kvSet(seenKey, chatKey({ who: "me", text: answer.text }));
          this.schedule(entry, session, answer.text, config.delaySec * 1000, "bp", messages[0]);
        } else if (answer.ok) {
          kvSet(seenKey, seen);
          this.record(entry, session, "silent", asks.join("\n"));
          log.info("XianyuIM", `${entry.account.id} bp 觉得不用回：${asks.join(" / ").slice(0, 40)}`);
        } else {
          entry.status.lastError = `bp 没答上来：${answer.error}`;
          log.error("XianyuIM", `${entry.account.id} ${entry.status.lastError}`);
          this.record(entry, session, "failed", asks.join("\n"), `bp 没答上来：${answer.error}`);
          if (fallback) {
            entry.recentRules.get(session)?.set(fallback.rule.id, Date.now());
            this.schedule(entry, session, fallback.text, config.delaySec * 1000, "rule", messages[0]);
          }
        }
      }
    } finally {
      entry.bpBusy.delete(session);
      entry.status.pending -= 1;
      notify();
    }
  }

  /** bp 说资料里没有：弹通知叫卖家来回（点通知调出客服窗口），买家那边先回一句「稍等」，30 分钟内只回一次 */
  private async askSeller(entry: Entry, session: string, asks: string[], itemId: string, peerId: string): Promise<void> {
    const buyer = buyerOf(session);
    const question = asks.join(" ").slice(0, 80);
    // 中介的商品（还没货的档）：原样转问原卖家，不打扰你；买家那边照样先回一句「稍等」
    const relayed = this.relay ? await this.relay(entry.account.id, { session, itemId, peerId }, asks.join("\n")).catch(() => false) : false;
    if (relayed) {
      log.info("XianyuIM", `${entry.account.id} 资料里没有，转问原卖家：${question}`);
      this.record(entry, session, "relay_ask", asks.join("\n"));
      if (entry.guard.takeStall(session, Date.now())) this.schedule(entry, session, STALL_TEXT, entry.config.delaySec * 1000, "stall", { itemId, peerId });
      return;
    }
    log.info("XianyuIM", `${entry.account.id} 资料里没有，等你回「${buyer}」：${question}`);
    this.record(entry, session, "ask", asks.join("\n"));
    const { Notification } = electron();
    if (Notification.isSupported()) {
      const notice = new Notification({ title: `闲鱼买家在等你回 · ${entry.account.nickname}`, body: `${buyer}：${question}` });
      notice.on("click", () => this.open(entry.account.id, { show: true }));
      notice.show();
    }
    if (entry.guard.takeStall(session, Date.now())) this.schedule(entry, session, STALL_TEXT, entry.config.delaySec * 1000, "stall", { itemId, peerId });
  }

  /** 记一条回复记录；库写不进去也不影响回复 */
  private record(entry: Entry, session: string, kind: XianyuLogKind, text: string, note?: string): void {
    try {
      recordXianyuLog({ accountId: entry.account.id, session, kind, text, note });
    } catch (error) {
      log.error("XianyuIM", `回复记录没存上：${messageOf(error)}`);
    }
  }

  /**
   * 中介用：打开「这个商品 + 这个人」的会话，返回会话键。已经停在这个会话就不动；有人在用窗口就隔 10 秒再试，最多 10 分钟。
   * 卖家会话的 peerId 是买家，买家侧（找原卖家）的 peerId 是原卖家。
   */
  async openChat(accountId: string, itemId: string, peerId: string): Promise<{ ok: true; session: string } | { ok: false; error: string }> {
    const entry = this.entries.get(accountId);
    if (!entry || entry.closed) return { ok: false, error: "客服窗口没开" };
    const deadline = Date.now() + 10 * 60_000;
    let navigated = false;
    entry.holdUntil = Date.now() + 30_000;
    while (Date.now() < deadline && !entry.closed) {
      const state = await this.page<{ conversationKey?: string; peerId?: string; settling?: boolean } | null>(entry, "state()", null).catch(() => null);
      if (state?.conversationKey?.endsWith(`#${itemId}`) && state.peerId === peerId && !state.settling) return { ok: true, session: state.conversationKey };
      if (!navigated || !state) {
        const opened = await this.page<{ ok?: boolean; busy?: boolean; error?: string } | null>(entry, `openChat(${JSON.stringify(itemId)}, ${JSON.stringify(peerId)})`, null).catch(() => null);
        if (opened && !opened.ok && !opened.busy) return { ok: false, error: opened.error ?? "开不了会话" };
        navigated = Boolean(opened?.ok);
      }
      await new Promise((resolve) => setTimeout(resolve, navigated ? 2000 : 10_000));
    }
    return { ok: false, error: "等了 10 分钟还是没进到这个会话" };
  }

  /** 中介用：客服页当前停在哪个会话（键、对方）和里面的消息；调用方核对是不是它要的会话 */
  async lines(accountId: string): Promise<{ key: string; peerId: string; lines: ChatLineView[] } | null> {
    const entry = this.entries.get(accountId);
    if (!entry || entry.closed) return null;
    entry.holdUntil = Math.max(entry.holdUntil, Date.now() + 30_000);
    const state = await this.page<{ conversationKey?: string; peerId?: string } | null>(entry, "state()", null).catch(() => null);
    const lines = await this.page<ChatLineView[] | null>(entry, "lines()", null).catch(() => null);
    return state && lines ? { key: state.conversationKey ?? "", peerId: state.peerId ?? "", lines } : null;
  }

  /** 中介用：在「这个商品 + 这个人」的会话里发一句（转给买家的货、转问原卖家的话） */
  async sendTo(accountId: string, target: { itemId: string; peerId: string }, text: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(accountId);
    if (!entry || entry.closed) return { ok: false, error: "客服窗口没开" };
    const opened = await this.openChat(accountId, target.itemId, target.peerId);
    if (!opened.ok) return opened;
    return await this.send(entry, text, opened.session);
  }

  /** 延时发一句。知道商品和买家（target）就先切回这个会话再发：中间窗口可能被中介切去找原卖家了 */
  private schedule(entry: Entry, session: string, text: string, delayMs: number, kind: "rule" | "bp" | "stall", target?: { itemId: string; peerId: string }): void {
    entry.status.pending += 1;
    setTimeout(() => {
      void (async () => {
        try {
          if (entry.closed || entry.window.isDestroyed()) return;
          if (entry.guard.isPaused(session, Date.now())) {
            log.info("XianyuIM", `${entry.account.id} 你已经亲自回了「${buyerOf(session)}」，这句不发：${text.slice(0, 20)}`);
            this.record(entry, session, "dropped", text, "你已经亲自回了");
            return;
          }
          if (!entry.guard.allowReply(session, Date.now())) {
            entry.status.lastError = "这个会话 2 分钟内已经自动回了 6 条，先停一停，没发：" + text.slice(0, 20);
            log.error("XianyuIM", `${entry.account.id} ${entry.status.lastError}`);
            this.record(entry, session, "failed", text, "2 分钟内已经自动回了 6 条，先停一停");
            return;
          }
          const sent = target?.itemId && target.peerId
            ? await this.sendTo(entry.account.id, target, text)
            : await this.send(entry, text, session);
          this.record(entry, session, sent.ok ? kind : "failed", text, sent.ok ? undefined : sent.error);
        } finally {
          entry.status.pending -= 1;
          notify();
        }
      })();
    }, Math.max(0, delayMs));
  }

  /** session 给了就只发给这个会话（页面已经切走就不发）；手动发送不给，发到当前会话 */
  private async send(entry: Entry, text: string, session?: string): Promise<{ ok: boolean; error?: string }> {
    const value = text.trim();
    if (!value || entry.closed || entry.view.webContents.isDestroyed()) return { ok: false, error: "客服窗口已经关了" };
    // 先记下来：页面上这条一出现就可能被读成买家消息（回声），guard 要认得它
    if (session) entry.guard.noteSent(session, value, Date.now());
    let lastError = "发送失败";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!entry.injected) await this.ensureInjected(entry);
        const result = await this.page<{ ok?: boolean; skipped?: boolean; error?: string }>(
          entry, `send(${JSON.stringify(value)}, ${JSON.stringify(session ?? "")})`, { ok: false, error: "页面上没有消息桥" },
        );
        if (result?.ok) {
          entry.status.outbound += 1;
          entry.status.lastReplyAt = Date.now();
          entry.status.lastError = null;
          notify();
          log.info("XianyuIM", `${entry.account.id} 已回复：${value.slice(0, 40)}`);
          return { ok: true };
        }
        lastError = result?.error ?? "发送失败";
        if (result?.skipped) break;
      } catch (error) {
        lastError = messageOf(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    entry.status.lastError = `没发出去（${lastError}）：${value.slice(0, 20)}`;
    notify();
    log.error("XianyuIM", `${entry.account.id} 回复失败：${lastError}`);
    return { ok: false, error: lastError };
  }
}

export const xianyuIm = new XianyuImController();
