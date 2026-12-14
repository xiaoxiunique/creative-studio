import type { ChildProcess } from "node:child_process";
import type { BrowserWindow, WebContentsView } from "electron";
import { CREDENTIAL_PLATFORMS, isPlatformId, platformInfo, type Account, type PlatformId } from "@shared/types";
import { store } from "./accounts/store";
import { log } from "./log";
import { chromeCookies } from "./chromeImport";
import {
  COOKIE_DOMAIN, LOGIN_URL, SESSION_COOKIES, SESSION_COOKIE_DOMAINS, clearPartition, cookies, importCookies,
  newPartition, parseCookieInput,
} from "./browser/partition";
import { hiddenWindow, loadPage } from "./browser/pages";
import { asPageHandle } from "../ports";
import { appWindow, attachPageView, loadRoute } from "./browser/windows";
import { identify } from "./platforms";
import { errorMessage, sleep, type PlatformProfile } from "./platforms/common";
import * as channels from "./platforms/channels/adapter";
import { CREATOR_HOME, backFromWechat } from "./platforms/kuaishou/renew";
import * as toutiaoRenew from "./platforms/toutiao/renew";
import * as xiaomifeng from "./platforms/xiaomifeng/client";
import * as zuiyou from "./platforms/zuiyou/client";
import { saveCredential } from "./platforms/credentials";
import { startAuthClicker } from "./wechatClicker";
import { routeNewLogin, routeQuickLogin } from "./wechatPorts";
import { askSmsCode, maskPhone, type SmsCode } from "./smsRelay";

/// 登录窗口（对照 Swift LoginWindow + PlatformLoginController）：独立窗口，主窗口关着、MCP open_login 也能弹。
/// 新登录用新分区；给已有账号重新登录用它自己的分区（环境不变）。每 2 秒看一次登录态 Cookie，有了就认人，认出后落库并检测。

export interface LoginState {
  platform: PlatformId;
  mode: "web" | "paste" | "protocol" | "chrome";
  relogin: { id: string; nickname: string } | null;
  phase: "web" | "saving" | "failed";
  message: string | null;
  authorization: string | null;
  url: string;
}

/** 微信登录框（open.weixin.qq.com）里显示着的「微信快捷登录」按钮；二维码区域里还藏着一个 */
const QUICK_BUTTON = `[...document.querySelectorAll(".js_quick_login_btn")].find((b) => b.offsetParent)`;

/** 手机远程登录（MCP login_start / login_status）看到的样子 */
export interface RemoteLogin {
  /** 登录窗口开着 */
  open: boolean;
  platform: PlatformId | null;
  relogin: { id: string; nickname: string } | null;
  phase: LoginState["phase"] | null;
  message: string | null;
  /** 微信登录框的二维码图片地址（手机上显示出来，用微信扫）；不是微信登录的平台为 null */
  qr: string | null;
  /** 二维码这会儿怎样：waiting 等扫 / scanned 扫了、等对方在手机上点允许 / cancelled 对方点了取消 / expired 过期了（login_refresh 换一个） */
  scan: "waiting" | "scanned" | "cancelled" | "expired" | null;
  /** 电脑上的微信开着并已登录：登录框里有「微信快捷登录」，可以 login_quick 一键登录（登上的是电脑微信自己的号） */
  quick: boolean;
  /** 最近一次登录的结果：登上的账号 id，或 null（窗口被关掉 / 还没结束） */
  accountId: string | null;
}

function initialMode(platform: PlatformId): "web" | "paste" | "protocol" | "chrome" {
  if (platform === "xiaomifeng") return "protocol";
  return CREDENTIAL_PLATFORMS.includes(platform) ? "paste" : "web";
}

class LoginController {
  private window: BrowserWindow | null = null;
  private view: WebContentsView | null = null;
  private state: LoginState | null = null;
  private partition = "";
  private freshPartition = false;
  private poll: NodeJS.Timeout | null = null;
  private reloadedFor: string | null = null;
  private finished = false;
  private clicker: ChildProcess | null = null;
  /** 小蜜蜂登录的验证码也请手机 App 填一份（短信验证码中转） */
  private sms: SmsCode | null = null;
  private waiters: Array<(account: Account | null) => void> = [];
  /** 最近一次登录登上的账号（手机远程登录轮询用）；开新的登录时清掉 */
  private lastAccount: string | null = null;
  /** 添加新账号时指定的快捷登录微信（昵称）：登录页只连它，登上后记成这个账号续登录用的微信 */
  private wechat: string | null = null;

  /** 打开登录窗口并等结果；用户关窗返回 null。最多等 10 分钟 */
  present(platform: PlatformId, relogin: Account | null): Promise<Account | null> {
    this.wechat = null;
    this.show(platform, relogin);
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      setTimeout(() => this.window?.close(), 600_000);
    });
  }

  /** visible false：窗口不显示（手机远程登录默认这样，电脑上什么都不弹），页面照样在后台加载、出二维码、认人 */
  show(platform: PlatformId, relogin: Account | null = null, visible = true) {
    if (this.window && !this.window.isDestroyed()) {
      if (!this.state?.relogin && !relogin) this.select(platform);
      if (visible) {
        this.window.show();
        this.window.focus();
      }
      return;
    }
    const window = appWindow({ width: 1280, height: 860, title: relogin ? `重新登录 · ${relogin.nickname}` : "添加账号", show: false });
    this.window = window;
    this.finished = false;
    this.state = {
      platform: relogin?.platform ?? platform,
      relogin: relogin ? { id: relogin.id, nickname: relogin.nickname } : null,
      phase: "web", message: null, authorization: null, url: "",
      mode: initialMode(relogin?.platform ?? platform),
    };
    loadRoute(window, "/login");
    if (visible) window.once("ready-to-show", () => window.show());
    window.on("closed", () => this.closed());
    this.openWeb(relogin);
  }

  getState(): LoginState | null {
    return this.state;
  }

  /** 手机远程登录：开登录窗口（不等结果），之后用 remote() 轮询 */
  /** 手机远程登录：开登录窗口（不等结果），之后用 remote() 轮询。之前开着的登录窗口先关掉，免得接着用上一回的平台 / 账号。
   *  visible 默认 false：电脑上不弹窗，静默在后台登录；10 分钟没登上自动关掉 */
  start(platform: PlatformId, relogin: Account | null, visible = false, wechat: string | null = null) {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.lastAccount = null;
    this.wechat = relogin ? null : wechat?.trim() || null;
    this.show(platform, relogin, visible);
    const window = this.window;
    setTimeout(() => { if (this.window === window) window?.close(); }, 600_000);
  }

  /** 微信登录框（视频号、快手、微博…的登录页里嵌的 open.weixin.qq.com）：二维码地址、有没有「微信快捷登录」 */
  private wechatFrame() {
    return this.view?.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith("https://open.weixin.qq.com/")) ?? null;
  }

  async remote(): Promise<RemoteLogin> {
    const box = await this.wechatFrame()?.executeJavaScript(
      `(() => {
        const i = document.querySelector(".js_qrcode_img");
        const shown = (sel) => [...document.querySelectorAll(sel)].some((e) => e.offsetParent);
        const scan = shown(".js_wx_after_scan") ? "scanned" : shown(".js_wx_after_cancel") ? "cancelled" : shown(".js_refresh_qrcode_mask") ? "expired" : "waiting";
        return { qr: i ? new URL(i.getAttribute("src"), location.href).href : null, scan, quick: Boolean(${QUICK_BUTTON}) };
      })()`,
    ).catch(() => null) as { qr: string | null; scan: RemoteLogin["scan"]; quick: boolean } | null | undefined;
    const s = this.state;
    return {
      open: s !== null, platform: s?.platform ?? null, relogin: s?.relogin ?? null, phase: s?.phase ?? null, message: s?.message ?? null,
      qr: box?.qr ?? null, scan: box?.scan ?? null, quick: box?.quick ?? false, accountId: this.lastAccount,
    };
  }

  /** 点登录框里的「微信快捷登录」；授权助手（开窗时已启动）去点微信弹出的「允许」 */
  async quickLogin(): Promise<boolean> {
    const frame = this.wechatFrame();
    if (!frame) return false;
    return await frame.executeJavaScript(`(() => { const b = ${QUICK_BUTTON}; if (b) b.click(); return Boolean(b); })()`).catch(() => false) as boolean;
  }

  close() {
    this.window?.close();
  }

  private push() {
    if (this.window && !this.window.isDestroyed() && this.state) {
      this.window.webContents.send("login-state", this.state);
    }
  }

  private openWeb(relogin: Account | null) {
    if (!this.window || !this.state) return;
    this.stopPolling();
    if (this.view) {
      this.window.contentView.removeChildView(this.view);
      this.view.webContents.close();
      this.view = null;
    }
    if (this.freshPartition && this.partition) void clearPartition(this.partition);
    this.partition = relogin?.partition ?? newPartition();
    this.freshPartition = !relogin;
    this.reloadedFor = null;
    const view = attachPageView(this.window, this.partition);
    this.view = view;
    view.setVisible(this.state.mode === "web" && !CREDENTIAL_PLATFORMS.includes(this.state.platform));
    view.webContents.on("did-navigate", (_e, url) => this.update({ url }));
    view.webContents.on("did-navigate-in-page", (_e, url) => this.update({ url }));
    if (CREDENTIAL_PLATFORMS.includes(this.state.platform)) {
      this.update({ url: this.state.platform === "xiaomifeng" ? "手机号 + 短信验证码登录" : "粘贴协议凭据" });
    } else {
      const url = LOGIN_URL[this.state.platform];
      // 重新登录时先让页面只连这个账号对应的微信（开着几个微信时），再打开登录页：登录框一打开就去找微信
      const wechat = this.wechat;
      const routed = relogin ? routeQuickLogin(relogin).catch((error) => log.error("Login", `${relogin.id} 没法指定微信：${errorMessage(error)}`))
        : wechat ? routeNewLogin(this.partition, wechat).catch((error) => {
          log.error("Login", `新登录没法指定微信「${wechat}」：${errorMessage(error)}`);
          this.update({ phase: "failed", message: errorMessage(error) });
          throw error;                                              // 连不上指定的微信就不开登录页，免得快捷登录连到别的微信
        }) : Promise.resolve();
      void routed.then(() => view.webContents.loadURL(url)).catch(() => {});
    }
    this.poll = setInterval(() => void this.check(), 2000);
    if (this.state.platform === "channels") this.startClicker("视频号创作平台");
    else if (this.state.platform === "kuaishou") this.startClicker("快手");
    else if (this.state.platform === "weibo") this.startClicker("微博平台");
    else if (this.state.platform === "toutiao") this.startClicker("今日头条");
    else if (this.state.platform === "wechat_mp") this.startClicker("微信公众平台");
    else this.stopClicker();
  }

  select(platform: string) {
    if (!this.state || this.state.relogin || !isPlatformId(platform) || platform === this.state.platform) return;
    this.state = {
      ...this.state, platform, phase: "web", message: null, authorization: null,
      mode: initialMode(platform),
    };
    this.push();
    this.openWeb(null);
  }

  setMode(mode: "web" | "paste" | "protocol" | "chrome") {
    if (!this.state) return;
    if (mode === "protocol" && this.state.platform !== "xiaomifeng") return;
    if (mode === "chrome" && CREDENTIAL_PLATFORMS.includes(this.state.platform)) return;
    if (CREDENTIAL_PLATFORMS.includes(this.state.platform) && mode === "web") return;
    this.update({ mode });
    this.view?.setVisible(mode === "web" && !CREDENTIAL_PLATFORMS.includes(this.state.platform));
  }

  /** 小蜜蜂手机号登录：发 URS 短信验证码 */
  async sendXiaomifengCode(phone: string): Promise<{ ok: boolean; message: string }> {
    if (!/^1\d{10}$/.test(phone)) {
      const message = "手机号格式不对，应为 11 位国内手机号";
      this.update({ phase: "failed", message });
      return { ok: false, message };
    }
    try {
      const result = await xiaomifeng.sendLoginCode(phone);
      this.update({ phase: "web", message: result.ok ? `${result.message}；也可以在手机 Agent Port 上填` : result.message });
      if (result.ok) void this.relayXiaomifengCode(phone);
      return result;
    } catch (error) {
      const message = errorMessage(error);
      this.update({ phase: "failed", message });
      return { ok: false, message };
    }
  }

  /** 验证码已发出：手机 App 收到推送，在那边填了就直接登录（这边填了就取消那一单） */
  private async relayXiaomifengCode(phone: string) {
    void this.sms?.cancel();
    const sms = await askSmsCode({ title: `网易小蜜蜂 · ${maskPhone(phone)}`, purpose: "登录", phone: maskPhone(phone), sent: true })
      .catch((error) => {
        log.info("Login", `没能请手机填验证码：${errorMessage(error)}`);
        return null;
      });
    if (!sms) return;
    this.sms = sms;
    try {
      const code = await sms.wait();
      if (this.sms === sms && this.state && !this.finished) await this.loginXiaomifeng(phone, code);
    } catch (error) {
      log.info("Login", `手机上的验证码没用上：${errorMessage(error)}`);
    } finally {
      if (this.sms === sms) this.sms = null;
    }
  }

  private dropSms() {
    void this.sms?.cancel();
    this.sms = null;
  }

  /** 小蜜蜂手机号登录：验证码换 URS 登录态，再换社区态并落账号 */
  async loginXiaomifeng(phone: string, code: string): Promise<{ ok: boolean; message: string }> {
    if (!this.state) return { ok: false, message: "登录窗口已关闭" };
    if (!/^1\d{10}$/.test(phone)) {
      const message = "手机号格式不对，应为 11 位国内手机号";
      this.update({ phase: "failed", message });
      return { ok: false, message };
    }
    if (!code.trim()) {
      const message = "请填写短信验证码";
      this.update({ phase: "failed", message });
      return { ok: false, message };
    }
    this.update({ phase: "saving", message: "正在验证并换取登录态…" });
    try {
      const { state, profile } = await xiaomifeng.loginByCode(phone, code.trim());
      const relogin = this.state.relogin;
      if (relogin && `xiaomifeng:${profile.uid}` !== relogin.id) {
        const message = `登录的是「${profile.nickname}」，不是要重新登录的「${relogin.nickname}」`;
        this.update({ phase: "failed", message });
        return { ok: false, message };
      }
      saveCredential(`xiaomifeng:${profile.uid}`, state);
      await this.finish(profile);
      return { ok: true, message: "登录成功" };
    } catch (error) {
      const message = errorMessage(error);
      this.update({ phase: "failed", message });
      return { ok: false, message };
    }
  }

  reload() {
    if (!this.state || CREDENTIAL_PLATFORMS.includes(this.state.platform)) return;
    if (this.view) void this.view.webContents.loadURL(LOGIN_URL[this.state.platform]).catch(() => {});
  }

  /** 粘贴 Cookie：写进本次登录的分区，回到网页模式重载，由轮询认人 */
  async paste(text: string): Promise<void> {
    if (!this.state) return;
    if (CREDENTIAL_PLATFORMS.includes(this.state.platform)) {
      await this.pasteCredential(text);
      return;
    }
    if (parseCookieInput(text, this.state.platform).length === 0) {
      this.update({ phase: "failed", message: "没有解析出 Cookie，格式应为 name=value; name2=value2，或浏览器扩展导出的 JSON 数组" });
      return;
    }
    const count = await importCookies(this.partition, this.state.platform, text);
    log.info("Login", `粘贴导入 ${count} 条 Cookie`);
    this.update({ phase: "web", message: `已导入 ${count} 条 Cookie，正在识别账号…` });
    this.setMode("web");
    this.reload();
  }

  /** 从开着调试端口的 Chrome 导入：读出它的 Cookie，照「粘贴 Cookie」导入（只留这个平台的域），再由轮询认人 */
  async importFromChrome(port: number): Promise<void> {
    if (!this.state || CREDENTIAL_PLATFORMS.includes(this.state.platform)) return;
    const label = platformInfo(this.state.platform).label;
    let json: string;
    try {
      json = await chromeCookies(port);
    } catch (error) {
      this.update({ phase: "failed", message: errorMessage(error) });
      return;
    }
    if (parseCookieInput(json, this.state.platform).length === 0) {
      this.update({ phase: "failed", message: `那个 Chrome 里没有${label}的 Cookie：先在它里面打开${label}并登录，再导入` });
      return;
    }
    await this.paste(json);
  }

  /** 小蜜蜂 / 最右：粘贴 SDK 导出的 JSON 凭据，校验通过后落盘并保存账号 */
  private async pasteCredential(text: string): Promise<void> {
    if (!this.state) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.update({ phase: "failed", message: "凭据不是 JSON，请粘贴 state.json / zuiyou_account.json 的完整内容" });
      return;
    }
    this.update({ phase: "saving", message: "正在校验凭据…" });
    try {
      const profile = await importCredential(this.state.platform, parsed);
      await this.finish(profile);
    } catch (error) {
      this.update({ phase: "failed", message: errorMessage(error) });
    }
  }

  private update(patch: Partial<LoginState>) {
    if (!this.state) return;
    this.state = { ...this.state, ...patch };
    this.push();
  }

  private checking = false;

  private async check() {
    if (!this.state || this.finished || this.checking) return;
    if (CREDENTIAL_PLATFORMS.includes(this.state.platform)) return;
    if (!this.view) return;
    this.checking = true;
    try {
      const platform = this.state.platform;
      const contents = this.view.webContents;
      // 快手走主站的微信登录，回来落在主站：去创作者中心，它凭主站登录态自动登录、种上创作者中心的 Cookie
      if (platform === "kuaishou" && backFromWechat(contents.getURL())) {
        void contents.loadURL(CREATOR_HOME).catch(() => {});
        return;
      }
      // 头条的微信登录本来是弹窗，授权完停在 SSO 中转页等关窗：这里换回登录地址（创作中心），由它认人
      if (platform === "toutiao" && toutiaoRenew.backFromWechat(contents.getURL())) {
        void contents.loadURL(LOGIN_URL.toutiao).catch(() => {});
        return;
      }
      if (platform === "toutiao" && toutiaoRenew.wechatNotBound(contents.getURL())) {
        if (this.state.message !== toutiaoRenew.NOT_BOUND_MESSAGE) this.update({ message: toutiaoRenew.NOT_BOUND_MESSAGE });
        return;
      }
      if (platform !== "channels") {
        const domains = SESSION_COOKIE_DOMAINS[platform] ?? [COOKIE_DOMAIN[platform]];
        const lists = await Promise.all(domains.map((domain) => cookies(this.partition, domain)));
        const token = lists.flat().find((c) => SESSION_COOKIES[platform].includes(c.name) && c.value)?.value;
        if (!token) return;
        const profile = await identify(platform, asPageHandle(contents), this.partition);
        if (!profile) {
          // 页面数据是登录前渲染的，重载一次让页面带上新登录态
          if (this.reloadedFor !== token) {
            this.reloadedFor = token;
            this.reload();
          }
          return;
        }
        await this.finish(profile);
      } else {
        const profile = await identify(platform, asPageHandle(contents), this.partition);
        if (profile) await this.finish(profile);
      }
    } catch (error) {
      log.error("Login", `检查登录态出错：${errorMessage(error)}`);
    } finally {
      this.checking = false;
    }
  }

  private async finish(profile: PlatformProfile) {
    if (!this.state || this.finished) return;
    const relogin = this.state.relogin;
    if (relogin && !this.isReloginTarget(relogin.id, profile)) {
      this.update({ phase: "failed", message: `登录的是「${profile.nickname}」，不是要重新登录的「${relogin.nickname}」，请换账号扫码` });
      return;
    }
    this.finished = true;
    this.dropSms();
    this.stopPolling();
    this.stopClicker();
    this.update({ phase: "saving", message: `已识别「${profile.nickname}」，正在保存并检测…` });
    log.info("Login", `${this.state.platform} 登录成功：uid=${profile.uid} ${profile.nickname}`);
    try {
      this.freshPartition = false;
      const saved = await store.saveLogin(this.state.platform, profile, this.partition);
      const account = this.wechat ? store.setLoginWechat(saved.id, this.wechat) : saved;
      this.resolve(account);
      this.window?.close();
    } catch (error) {
      this.finished = false;
      this.update({ phase: "failed", message: `保存失败：${errorMessage(error)}` });
    }
  }

  /** 登录得到的是不是要重新登录的那个账号；视频号按名字认（`channels.isSameAccount`） */
  private isReloginTarget(id: string, profile: PlatformProfile): boolean {
    if (!this.state) return false;
    if (`${this.state.platform}:${profile.uid}` === id) return true;
    const account = this.state.platform === "channels" ? store.account(id) : null;
    return account !== null && channels.isSameAccount(account, profile);
  }

  private resolve(account: Account | null) {
    if (account) this.lastAccount = account.id;
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve(account);
  }

  private stopPolling() {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  private startClicker(app: string) {
    this.stopClicker();
    this.clicker = startAuthClicker((line) => this.update({ authorization: line }), app);
  }

  private stopClicker() {
    this.clicker?.kill();
    this.clicker = null;
  }

  private closed() {
    this.dropSms();
    this.stopPolling();
    this.stopClicker();
    if (this.freshPartition && this.partition) void clearPartition(this.partition);
    // 窗口里嵌的登录页不跟着窗口销毁：不关掉的话一直开着，还会抢着连本机微信，让下一个登录页的「微信快捷登录」时有时无
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.window = null;
    this.view = null;
    this.state = null;
    this.resolve(null);
  }
}

export const login = new LoginController();

/** MCP：手机号 + 短信验证码登录小蜜蜂，保存账号并检测 */
export async function importXiaomifengLogin(phone: string, code: string): Promise<Account> {
  const { state, profile } = await xiaomifeng.loginByCode(phone, code);
  saveCredential(`xiaomifeng:${profile.uid}`, state);
  const partition = store.account(`xiaomifeng:${profile.uid}`)?.partition ?? newPartition();
  return await store.saveLogin("xiaomifeng", profile, partition);
}

/** 解析并校验协议凭据；先按 `${platform}:${uid}` 落盘，saveLogin 检测时直接读 */
export async function importCredential(platform: PlatformId, input: unknown): Promise<PlatformProfile> {
  if (platform === "xiaomifeng") {
    const profile = await xiaomifeng.identify(input);
    if (!profile) throw new Error("小蜜蜂凭据没有认出账号，可能已失效");
    saveCredential(`${platform}:${profile.uid}`, input);
    return profile;
  }
  if (platform === "zuiyou") {
    const { profile, account } = await zuiyou.identify(input);
    saveCredential(`${platform}:${profile.uid}`, account);
    return profile;
  }
  throw new Error(`${platformInfo(platform).label} 不支持协议凭据`);
}

/** MCP import_cookie：不开窗口，用一段 Cookie 新建分区、后台打开平台页认人、落库并检测 */
export async function importCookieHeadless(platform: PlatformId, header: string): Promise<Account> {
  if (CREDENTIAL_PLATFORMS.includes(platform)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(header);
    } catch {
      throw new Error(`${platformInfo(platform).label} 要传 SDK 导出的 JSON 凭据，不是 Cookie`);
    }
    const profile = await importCredential(platform, parsed);
    const partition = store.account(`${platform}:${profile.uid}`)?.partition ?? newPartition();
    return await store.saveLogin(platform, profile, partition);
  }
  if (parseCookieInput(header, platform).length === 0) {
    throw new Error("没有解析出 Cookie，格式应为 name=value; name2=value2，或浏览器扩展导出的 JSON 数组");
  }
  const partition = newPartition();
  await importCookies(partition, platform, header);
  const window = hiddenWindow(partition, "shizhen-import");
  try {
    await loadPage(window.webContents, LOGIN_URL[platform]);
    let profile = null;
    for (let attempt = 0; attempt < 5 && !profile; attempt++) {
      await sleep(1500);
      profile = await identify(platform, asPageHandle(window.webContents), partition);
    }
    if (!profile) throw new Error(`没有认出登录用户：Cookie 可能无效或已过期（${platformInfo(platform).label}）`);
    window.destroy();
    return await store.saveLogin(platform, profile, partition);
  } catch (error) {
    await clearPartition(partition).catch(() => {});
    throw error;
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}
