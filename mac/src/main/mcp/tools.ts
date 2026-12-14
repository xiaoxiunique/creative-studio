import { existsSync, statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { aiGuide } from "@shared/guide";
import { CREDENTIAL_PLATFORMS, HEALTH_LABEL, PLATFORMS, isPlatformId, platformInfo, type AccountSummary, type PlatformId, type SessionCheck, type ToolKind } from "@shared/types";
import { store } from "../accounts/store";
import { openAccountBrowser } from "../accountBrowser";
import { cookies, COOKIE_DOMAIN, cookieHeader } from "../browser/partition";
import { ports } from "../../ports";
import { loadSettings } from "../settings";
import { importCookieHeadless, importXiaomifengLogin, login } from "../login";
import { ADAPTERS } from "../platforms";
import { delistXianyuItem, listXianyuManageItems } from "../platforms/xianyu/items";
import * as xianyuPhone from "../platforms/xianyu/phone";
import type { ForkDraft, ForkSource } from "@shared/xianyu-fork";
import { brokerOverview } from "../platforms/xianyu/brokerActions";
import { isPlatformError, sleep, type PlatformPost } from "../platforms/common";
import * as channels from "../platforms/channels/adapter";
import * as channelsPublish from "../platforms/channels/publish";
import * as douyinPublish from "../platforms/douyin/publish";
import * as xhsWeb from "../platforms/xhs/publish";
import * as xianyu from "../platforms/xianyu/client";
import * as weibo from "../platforms/weibo/client";
import * as weiboVideo from "../platforms/weibo/publishVideo";
import * as toutiao from "../platforms/toutiao/client";
import * as toutiaoVideo from "../platforms/toutiao/publishVideo";
import * as wechatMp from "../platforms/wechat_mp/client";
import { askSmsCode, maskPhone } from "../smsRelay";
import * as douyinComments from "../platforms/douyin/comments";
import * as channelsComments from "../platforms/channels/comments";
import type { UnrepliedComment } from "../comments";
import * as threads from "../platforms/threads/client";
import * as kuaishou from "../platforms/kuaishou/client";
import * as xiaomifeng from "../platforms/xiaomifeng/client";
import * as zuiyou from "../platforms/zuiyou/client";
import * as bilibili from "../platforms/bilibili/client";
import * as youtubePublish from "../platforms/youtube/publish";
import { QUICK_LOGIN_PORTS, loginWechat, wechatOnPort } from "../wechatPorts";

/// 全部 MCP 工具。公共工具管账号、登录态和页面租用；平台工具直接调平台适配器。

export type Args = Record<string, any>;

export interface ToolContext {
  endpoint: PlatformId | null;
  client: string;
  accountId: string | null;
}

export interface Tool {
  name: string;
  description: string;
  kind: ToolKind;
  platform: PlatformId | null;
  properties: Record<string, unknown>;
  required: string[];
  /** 写操作的一句话说明（确认框里显示） */
  summary?: (args: Args) => string;
  run: (args: Args, context: ToolContext) => Promise<unknown>;
}

export class ToolError extends Error {}

const strParam = (description: string) => ({ type: "string", description });
const intParam = (description: string) => ({ type: "integer", description });
const boolParam = (description: string) => ({ type: "boolean", description });
const objParam = (description: string) => ({ type: "object", description });
const accountParam = { accountId: strParam("账号 id；该平台只有一个可用账号时可省略") };

const argString = (args: Args, key: string): string | null => {
  const value = args[key];
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : null;
};
const requireString = (args: Args, key: string) => {
  const value = argString(args, key);
  if (!value) throw new ToolError(`缺少参数 ${key}`);
  return value;
};
const argInt = (args: Args, key: string) => {
  const value = Number(args[key]);
  return Number.isFinite(value) ? Math.trunc(value) : null;
};
const argBool = (args: Args, key: string): boolean | null => (typeof args[key] === "boolean" ? args[key] : null);

const platformNames = PLATFORMS.map((p) => p.id).join(" / ");

function platformArg(args: Args): PlatformId | null {
  const raw = argString(args, "platform");
  if (!raw) return null;
  if (!isPlatformId(raw)) throw new ToolError(`不支持的平台：${raw}；可用 ${platformNames}`);
  return raw;
}

function localFile(path: string): string {
  const full = resolvePath(path.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
  if (!existsSync(full) || statSync(full).isDirectory()) throw new ToolError(`找不到文件：${path}`);
  return full;
}

const iso = (at: number | null | undefined) => (at ? new Date(at).toISOString() : null);

// MARK: - 账号解析与执行

/** 找到要操作的账号。没传 accountId 时：该平台只有一个可用账号就用它，否则报错并列出候选 */
function resolve(args: Args, platform: PlatformId | null, context: ToolContext): AccountSummary {
  const scope = platform ?? context.endpoint;
  const id = argString(args, "accountId");
  if (id) {
    const summary = store.summary(id);
    if (!summary) throw new ToolError(`没有这个账号：${id}。先调用 list_accounts 看可用账号`);
    if (scope && summary.account.platform !== scope) throw new ToolError(`${id} 不是${platformInfo(scope).label}账号`);
    context.accountId = summary.account.id;
    return summary;
  }
  const candidates = store.summaries().filter((s) => !scope || s.account.platform === scope);
  const usable = candidates.filter((s) => s.health !== "expired" && s.health !== "banned");
  if (usable.length === 1) {
    context.accountId = usable[0].account.id;
    return usable[0];
  }
  if (candidates.length === 0) throw new ToolError(`没有可用的${scope ? platformInfo(scope).label : ""}账号：请用户先登录（open_login）`);
  throw new ToolError("需要 accountId，候选：" + candidates.map((s) => `${s.account.id}（${s.account.nickname}，${HEALTH_LABEL[s.health]}）`).join("；"));
}

const loginHint = (summary: AccountSummary) =>
  `账号「${summary.account.nickname}」登录已失效。请让用户重新登录：调用 open_login，参数 {"platform": "${summary.account.platform}", "accountId": "${summary.account.id}"}`;

/** 以账号身份调平台：登录态类错误记进检测记录，失效时提示重新登录 */
async function withAccount<T>(summary: AccountSummary, tool: string, body: () => Promise<T>): Promise<T> {
  if (summary.health === "expired") throw new ToolError(loginHint(summary));
  try {
    return await body();
  } catch (error) {
    if (ports().page.takeCancelled(summary.account.id)) throw new ToolError("发布被手动停止了");
    store.recordFailure(error, summary.account, tool);
    if (isPlatformError(error, "loginRequired")) throw new ToolError(loginHint(summary));
    throw error;
  }
}

function accountName(args: Args, platform: PlatformId | null = null): string {
  const id = argString(args, "accountId");
  if (id) return store.account(id)?.nickname ?? id;
  const usable = store.summaries().filter((s) => (!platform || s.account.platform === platform) && s.health !== "expired");
  return usable.length === 1 ? usable[0].account.nickname : "未指定账号";
}

// MARK: - JSON

export function accountJSON(summary: AccountSummary) {
  const { account } = summary;
  return {
    accountId: account.id, platform: account.platform, nickname: account.nickname, handle: account.handle,
    status: summary.health, statusLabel: HEALTH_LABEL[summary.health], needsAttention: summary.needsAttention,
    lastCheckedAt: iso(summary.checks[0]?.checkedAt), lastCheckDetail: summary.checks[0]?.detail ?? null,
    metrics: summary.metrics, autoRenew: summary.autoRenew, loginWechat: loginWechat(account),
  };
}

const checkJSON = (check: SessionCheck) => ({
  checkedAt: iso(check.checkedAt), result: check.result, detail: check.detail, durationMs: check.durationMs, trigger: check.trigger,
});

const postJSON = (post: PlatformPost) => ({
  id: post.id, type: post.type, title: post.title, text: post.text?.slice(0, 300) ?? null, visibility: post.visibility,
  publishedAt: iso(post.publishedAt), url: post.url, coverUrl: post.coverUrl, metrics: post.metrics, extra: post.extra,
});

// MARK: - 公共

function common(): Tool[] {
  return [
    {
      name: "list_accounts",
      description: "列出账号：平台、昵称、平台号、登录状态（ok / expired / verify 需身份验证 / banned / error 检测出错 / unchecked，以最近一次检测为准）、最近检测、最新指标",
      kind: "read", platform: null,
      properties: { platform: strParam(`只看某个平台：${platformNames}；平台端点下默认就是该平台`), status: strParam("只看某个状态，如 expired") },
      required: [],
      run: async (args, context) => {
        const platform = platformArg(args) ?? context.endpoint;
        const status = argString(args, "status");
        return store.summaries()
          .filter((s) => !platform || s.account.platform === platform)
          .filter((s) => !status || s.health === status)
          .map(accountJSON);
      },
    },
    {
      name: "get_account",
      description: "单个账号：资料、登录状态、最新指标、近 30 天逐日指标、最近 10 次检测记录",
      kind: "read", platform: null,
      properties: { accountId: strParam("账号 id（list_accounts 返回的 accountId）") }, required: ["accountId"],
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        const history: Record<string, Record<string, number>> = {};
        for (const row of store.metricHistory(summary.account.id)) (history[row.day] ??= {})[row.metric] = row.value;
        return { ...accountJSON(summary), metricHistory: history, checks: summary.checks.map(checkJSON) };
      },
    },
    {
      name: "check_session",
      description: "立即检测登录态并返回结果。传 accountId 检测一个；否则检测 platform（平台端点下默认该平台）的全部账号；都不传检测全部",
      kind: "read", platform: null,
      properties: { accountId: strParam("账号 id"), platform: strParam(`平台：${platformNames}`) }, required: [],
      run: async (args, context) => {
        const targets = argString(args, "accountId")
          ? [resolve(args, null, context)]
          : store.summaries().filter((s) => {
            const platform = platformArg(args) ?? context.endpoint;
            return !platform || s.account.platform === platform;
          });
        const results = [];
        for (const target of targets) {
          const record = await store.check(target.account, "mcp");
          results.push({ ...accountJSON(store.summary(target.account.id) ?? target), check: checkJSON(record) });
        }
        return results;
      },
    },
    {
      name: "open_login",
      description: "在电脑上弹出平台登录窗口，等用户登录完成后返回账号（最多等 10 分钟）。账号失效时用它让用户重新登录；传 accountId 表示给这个账号重新登录",
      kind: "ui", platform: null,
      properties: { platform: strParam(`平台：${platformNames}`), accountId: strParam("要重新登录的账号 id（可选）") },
      required: ["platform"],
      run: async (args, context) => {
        const platform = platformArg(args) ?? context.endpoint;
        if (!platform) throw new ToolError("缺少参数 platform");
        const id = argString(args, "accountId");
        const relogin = id ? store.account(id) : null;
        const account = await login.present(platform, relogin);
        if (!account) throw new ToolError("用户关闭了登录窗口，没有完成登录");
        context.accountId = account.id;
        const summary = store.summary(account.id);
        return summary ? accountJSON(summary) : { accountId: account.id };
      },
    },
    {
      name: "login_start",
      description: "给手机远程登录用：在电脑上后台开平台登录页（默认不显示窗口，show: true 才弹出来），不等结果马上返回，之后用 login_status 轮询（二维码地址、能不能一键登录、登上没有）。传 accountId 表示给这个账号重新登录。视频号这类微信登录的平台：电脑上的微信开着时 login_quick 一键登录，否则把 qr 显示给用户用手机微信扫",
      kind: "ui", platform: null,
      properties: {
        platform: strParam(`平台：${platformNames}`), accountId: strParam("要重新登录的账号 id（可选）"),
        show: boolParam("在电脑上显示登录窗口（默认 false：静默，电脑上不弹窗）"),
        wechat: strParam("添加新账号时用电脑上哪个微信快捷登录（微信昵称，list_wechats 能看到）；开着几个微信时要填，登上后续登录也用它"),
      },
      required: ["platform"],
      run: async (args, context) => {
        const platform = platformArg(args) ?? context.endpoint;
        if (!platform) throw new ToolError("缺少参数 platform");
        const id = argString(args, "accountId");
        const relogin = id ? store.account(id) : null;
        if (id && !relogin) throw new ToolError(`没有账号 ${id}`);
        login.start(platform, relogin, argBool(args, "show") === true, argString(args, "wechat") ?? null);
        await sleep(3000);
        return await login.remote();
      },
    },
    {
      name: "login_status",
      description: "login_start 开的登录现在怎样：open 窗口还开着、phase（web 等扫码 / saving 保存中 / failed）、message、qr 微信二维码图片地址、scan（waiting / scanned 已扫等确认 / cancelled / expired）、quick 能不能一键登录、accountId 登上的账号（登上后窗口自动关，open 变 false）",
      kind: "read", platform: null,
      properties: {},
      required: [],
      run: async () => {
        const remote = await login.remote();
        const summary = remote.accountId ? store.summary(remote.accountId) : null;
        return { ...remote, account: summary ? accountJSON(summary) : null };
      },
    },
    {
      name: "login_quick",
      description: "点登录窗口里的「微信快捷登录」（电脑上的微信开着并已登录时才有），授权助手自动点微信弹出的「允许」；之后用 login_status 看登上没有",
      kind: "ui", platform: null,
      properties: {},
      required: [],
      run: async () => {
        if (!(await login.quickLogin())) throw new ToolError("登录页上没有「微信快捷登录」：电脑上的微信要开着并已登录，或者改用扫码");
        return { clicked: true };
      },
    },
    {
      name: "login_refresh",
      description: "二维码过期或对方点了取消时，重新打开登录页换一个新二维码（login_status 的 scan 为 expired / cancelled 时用）",
      kind: "ui", platform: null,
      properties: {},
      required: [],
      run: async () => {
        login.reload();
        await sleep(3000);
        return await login.remote();
      },
    },
    {
      name: "login_cancel",
      description: "关掉 login_start 开的登录窗口（没登完就放弃）",
      kind: "ui", platform: null,
      properties: {},
      required: [],
      run: async () => {
        login.close();
        return { closed: true };
      },
    },
    ...commentTools(),
    {
      name: "set_auto_renew",
      description: "打开或关掉一个账号的自动续登录（视频号、快手、微博、头条、公众号用电脑上的微信续，抖音用短信验证码）。"
        + "不是电脑上微信那个人的号（比如家人的视频号）要关掉，不然续一次就会挤掉电脑微信自己那个号的登录",
      kind: "write", platform: null,
      properties: { ...accountParam, on: boolParam("true 打开，false 关掉") },
      required: ["accountId", "on"],
      summary: (args) => `${args.on === true ? "打开" : "关掉"}${accountName(args)}的自动续登录`,
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        if (summary.autoRenew === null) throw new Error(`${platformInfo(summary.account.platform).label}不能自动续登录`);
        store.setAutoRenew(summary.account.id, argBool(args, "on") === true);
        return accountJSON(store.summary(summary.account.id)!);
      },
    },
    {
      name: "set_login_phone",
      description: "给账号存登录手机号（只存在本机）。抖音号退出登录后，薯薯会用这个号码点「获取验证码」，再请用户在手机 App 上填验证码，自动登录回来",
      kind: "secret", platform: null,
      properties: { ...accountParam, phone: strParam("11 位手机号") },
      required: ["accountId", "phone"],
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        const account = store.setLoginPhone(summary.account.id, requireString(args, "phone"));
        return { accountId: account.id, loginPhone: maskPhone(account.extra.loginPhone ?? "") };
      },
    },
    {
      name: "set_login_wechat",
      description: "给账号指定续登录用哪个电脑微信授权（填微信昵称）。电脑上开着几个微信（比如复制出来的副本登着家人的号）时，"
        + "自动续登录和重新登录窗口只让这个账号的页面连那个微信；传空字符串清掉，回到用电脑上唯一开着的微信。返回电脑上现在开着的微信",
      kind: "write", platform: null,
      properties: { ...accountParam, wechat: strParam("微信昵称，和电脑微信里显示的一样；空字符串清掉") },
      required: ["accountId", "wechat"],
      summary: (args) => `${accountName(args)}续登录用微信「${String(args.wechat ?? "")}」`,
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        const account = store.setLoginWechat(summary.account.id, String(args.wechat ?? ""));
        const open = await Promise.all(QUICK_LOGIN_PORTS.map(async (port) => ({ port, wechat: await wechatOnPort(port) })));
        return { accountId: account.id, loginWechat: loginWechat(account), openWechats: open.filter((o) => o.wechat) };
      },
    },
    {
      name: "list_wechats",
      description: "电脑上现在开着、登着号的微信（昵称和快捷登录端口）。set_login_wechat 要填的就是这里的昵称",
      kind: "read", platform: null,
      properties: {},
      required: [],
      run: async () => {
        const open = await Promise.all(QUICK_LOGIN_PORTS.map(async (port) => ({ port, wechat: await wechatOnPort(port) })));
        return { wechats: open.filter((o) => o.wechat) };
      },
    },
    {
      name: "ask_sms_code",
      description: "请用户在手机 App（Agent Port）上填短信验证码：手机收到推送，点开能看到是哪个账号、给哪个号发的，填了验证码这里就返回。"
        + "登录 / 验证流程里先让平台把短信发出去，再调这个（sent 默认 true）；还没发就传 sent: false，手机上会显示「马上要发」。最多等 waitMinutes 分钟（默认 10）",
      kind: "ui", platform: null,
      properties: {
        title: strParam("哪个平台的哪个账号，如「抖音 · 全占说」"), purpose: strParam("用途，如「登录」「发布验证」"),
        phone: strParam("手机号（会打码显示）"), sent: boolParam("验证码已经发出去了，默认 true"),
        waitMinutes: strParam("最多等几分钟，默认 10，最多 15"),
      },
      required: ["title"],
      run: async (args) => {
        const sms = await askSmsCode({
          title: requireString(args, "title"), purpose: argString(args, "purpose") ?? "",
          phone: maskPhone(argString(args, "phone") ?? ""), sent: argBool(args, "sent") !== false,
        });
        const minutes = Math.min(15, Math.max(1, Number(argString(args, "waitMinutes") ?? 10) || 10));
        try {
          return { code: await sms.wait(minutes * 60_000) };
        } catch (error) {
          await sms.cancel();
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "open_account_page",
      description: "在电脑上用这个账号的浏览器环境打开平台页面窗口（给用户看 / 让用户完成身份验证）。可传 url，不传打开平台主页",
      kind: "ui", platform: null,
      properties: { accountId: strParam("账号 id"), url: strParam("要打开的地址（可选）") }, required: ["accountId"],
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        openAccountBrowser(summary.account, argString(args, "url") ?? undefined);
        return { opened: summary.account.id };
      },
    },
    {
      name: "import_cookie",
      description: "添加或更新账号。网页平台传浏览器复制的 Cookie（写进新的浏览器环境后识别）；"
        + "网易小蜜蜂传 SDK 导出的 state.json，最右传 zuiyou_account.json（整段 JSON 文本）。"
        + "别的浏览器的 Cookie 换到这里，平台网页可能认成未登录（小红书 www 页实测如此），接口照常可用；要网页也登录请用 open_login。抖音不建议导入（写操作要的安全密钥不在 Cookie 里）",
      kind: "write", platform: null,
      properties: { platform: strParam(`平台：${platformNames}`), cookie: strParam("Cookie（name=value; …）或小蜜蜂 / 最右的凭据 JSON 文本") },
      required: ["platform", "cookie"],
      summary: (args) => `用一段 Cookie 添加 ${argString(args, "platform") ?? ""} 账号`,
      run: async (args, context) => {
        const platform = platformArg(args) ?? context.endpoint;
        if (!platform) throw new ToolError("缺少参数 platform");
        const account = await importCookieHeadless(platform, requireString(args, "cookie"));
        context.accountId = account.id;
        const summary = store.summary(account.id);
        return summary ? accountJSON(summary) : { accountId: account.id };
      },
    },
    {
      name: "get_cookie",
      description: "返回账号浏览器环境里该平台的 Cookie 原文",
      kind: "secret", platform: null,
      properties: { accountId: strParam("账号 id"), format: strParam("header（默认，name=value; …）或 json") },
      required: ["accountId"],
      run: async (args, context) => {
        const { account } = resolve(args, null, context);
        if (CREDENTIAL_PLATFORMS.includes(account.platform)) {
          throw new ToolError(`${platformInfo(account.platform).label} 用协议凭据，没有 Cookie；需要迁移请重新导出凭据 JSON`);
        }
        const list = await cookies(account.partition, COOKIE_DOMAIN[account.platform]);
        if (list.length === 0) throw new ToolError("这个账号的浏览器环境里没有 Cookie");
        if (argString(args, "format") === "json") {
          return list.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, httpOnly: c.httpOnly, expirationDate: c.expirationDate ?? null }));
        }
        return cookieHeader(list);
      },
    },
    {
      name: "remove_account",
      description: "从本机删除账号及其浏览器环境（Cookie、本地存储）、检测记录",
      kind: "write", platform: null,
      properties: { accountId: strParam("账号 id") }, required: ["accountId"],
      summary: (args) => `删除账号 ${accountName(args)}`,
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        await store.remove(summary.account.id);
        return { removed: summary.account.id };
      },
    },
    {
      name: "get_usage_guide",
      description: "这套工具的使用说明：账号状态怎么看、失效怎么处理、什么时候用现成工具、怎么租页面用 Playwright / Puppeteer / CDP 自己操作浏览器。第一次用或不确定流程时先调它",
      kind: "read", platform: null, properties: {}, required: [],
      run: async () => aiGuide(`http://127.0.0.1:${loadSettings().cdpPort}`),
    },
    {
      name: "browser_acquire_page",
      description: "租用一个账号的浏览器页面给你自己操作：在该账号的浏览器环境（和登录同一个，已登录）里开一个独立页面，返回 cdpUrl 和 targetId。"
        + "用 Playwright（chromium.connectOverCDP(cdpUrl)，在 contexts 里按 Target.getTargetInfo 的 targetId 找页面）、Puppeteer（puppeteer.connect({ browserURL: cdpUrl })，browser.targets() 里按 targetId 找）或直接 CDP 操作。"
        + "不要自己新开页面（不在账号环境里）。多个 AI 可以各租各的页面并行操作；同一账号的写操作请排队。用完调用 browser_release_page",
      kind: "ui", platform: null,
      properties: {
        accountId: strParam("账号 id"), url: strParam("页面先打开的地址（可选）"),
        visible: boolParam("true = 显示窗口（调试用），默认隐藏"), owner: strParam("谁在用（显示在 App 里），默认调用方客户端名"),
      },
      required: ["accountId"],
      run: async (args, context) => {
        const summary = resolve(args, null, context);
        const lease = await ports().page.acquirePage(summary.account, argString(args, "owner") ?? context.client, argString(args, "url"), argBool(args, "visible") === true);
        const port = loadSettings().cdpPort;
        return { ...lease, cdpUrl: `http://127.0.0.1:${port}`, pageWebSocketUrl: `ws://127.0.0.1:${port}/devtools/page/${lease.targetId}` };
      },
    },
    {
      name: "browser_release_page",
      description: "归还 browser_acquire_page 租的页面（关掉它）",
      kind: "ui", platform: null,
      properties: { pageId: strParam("租用时返回的 pageId") }, required: ["pageId"],
      run: async (args) => ({ released: ports().page.releasePage(requireString(args, "pageId")) }),
    },
    {
      name: "browser_list_pages",
      description: "列出账号的浏览器页面：AI 租用的页面（pageId、使用者、targetId、地址、是否显示）、各账号的后台页（检测 / 平台工具 / 发布在跑的页面，是否正在运行），以及调试端口地址",
      kind: "read", platform: null, properties: {}, required: [],
      run: async () => ({ cdpUrl: `http://127.0.0.1:${loadSettings().cdpPort}`, pages: ports().page.listLeases(), workers: ports().page.workerInfos() }),
    },
    {
      name: "publish_cancel",
      description: "停止账号正在进行的发布：关掉它的后台页，上传和填表立刻中断，那次发布调用报「发布被手动停止了」。"
        + "如果已经点过发布，作品可能已经发出去了，要去平台上核对。没有在跑的事返回 stopped: false",
      kind: "ui", platform: null,
      properties: { ...accountParam }, required: ["accountId"],
      run: async (args, context) => ({ stopped: ports().page.cancelWorker(resolve(args, null, context).account.id) }),
    },
    {
      name: "browser_show_page",
      description: "显示或隐藏租用的页面窗口（调试时看页面现状用）",
      kind: "ui", platform: null,
      properties: { pageId: strParam("pageId"), visible: boolParam("true 显示 / false 隐藏") }, required: ["pageId", "visible"],
      run: async (args) => ({ ok: ports().page.setLeaseVisible(requireString(args, "pageId"), argBool(args, "visible") === true) }),
    },
  ];
}

// MARK: - 平台工具模板

function listPosts(platform: PlatformId, name: string, description: string): Tool {
  return {
    name, description, kind: "read", platform,
    properties: { ...accountParam, cursor: strParam("翻页游标，上一页返回的 nextCursor；第一页不传") }, required: [],
    run: async (args, context) => {
      const summary = resolve(args, platform, context);
      const page = await withAccount(summary, name, () => ADAPTERS[platform].fetchPosts!(summary.account, argString(args, "cursor")));
      return { accountId: summary.account.id, posts: page.posts.map(postJSON), nextCursor: page.nextCursor };
    },
  };
}

function setVisibility(platform: PlatformId, name: string, idName: string): Tool {
  const noun = platformInfo(platform).postNoun;
  return {
    name, description: "设为仅自己可见（private: true）或恢复公开（private: false）", kind: "write", platform,
    properties: { ...accountParam, [idName]: strParam(`${noun} id（列表返回的 id）`), private: boolParam("true = 仅自己可见，false = 公开") },
    required: [idName, "private"],
    summary: (args) => `把${platformInfo(platform).label}${noun} ${argString(args, idName) ?? ""} ${args.private === false ? "设为公开" : "设为仅自己可见"}（${accountName(args, platform)}）`,
    run: async (args, context) => {
      const summary = resolve(args, platform, context);
      const id = requireString(args, idName);
      const isPrivate = argBool(args, "private");
      if (isPrivate === null) throw new ToolError("缺少参数 private");
      await withAccount(summary, name, () => ADAPTERS[platform].setVisibility!(summary.account, id, isPrivate));
      return { [idName]: id, private: isPrivate };
    },
  };
}

function deletePost(platform: PlatformId, name: string, idName: string): Tool {
  const noun = platformInfo(platform).postNoun;
  return {
    name, description: `删除线上${noun}（不可恢复）`, kind: "write", platform,
    properties: { ...accountParam, [idName]: strParam(`${noun} id`) }, required: [idName],
    summary: (args) => `删除${platformInfo(platform).label}${noun} ${argString(args, idName) ?? ""}（不可恢复，${accountName(args, platform)}）`,
    run: async (args, context) => {
      const summary = resolve(args, platform, context);
      const id = requireString(args, idName);
      await withAccount(summary, name, () => ADAPTERS[platform].deletePost!(summary.account, id));
      return { [idName]: id, deleted: true };
    },
  };
}

// MARK: - 小红书

function xiaohongshu(): Tool[] {
  return [
    listPosts("xiaohongshu", "xhs_list_notes", "已发表笔记（每页约 10 条）：标题、类型、可见性、发布时间、浏览 / 点赞 / 收藏 / 评论数"),
    {
      name: "xhs_publish_note",
      description: "发布小红书笔记（在创作服务平台网页上操作，不走接口）。图文传 images（本机图片绝对路径，按顺序，最多 18 张）；视频传 video（本机视频绝对路径）和可选 cover（不传用视频第一帧）。"
        + "private 为 true 发成仅自己可见；postTime 传 ISO 8601 时间为定时发布。"
        + "话题和 @ 暂不支持关联：正文里写的 #话题 会作为普通文字发出。dryRun 为 true 时只做本地预检（文件、标题正文长度），不打开网页",
      kind: "write", platform: "xiaohongshu",
      properties: {
        ...accountParam, title: strParam("标题"), desc: strParam("正文"),
        images: { type: "array", items: { type: "string" }, description: "图文：本机图片绝对路径，按顺序" },
        video: strParam("视频：本机视频绝对路径（传了就发视频笔记，忽略 images）"),
        cover: strParam("视频封面：本机图片绝对路径；不传用视频第一帧"),
        private: boolParam("true = 仅自己可见，默认 false（公开）"),
        postTime: strParam("定时发布时间，ISO 8601，如 2026-11-01T20:00:00+08:00；不传立即发布"),
        dryRun: boolParam("true = 只预检不发布"),
      },
      required: ["title"],
      summary: (args) => `发布小红书${args.video ? "视频" : "图文"}笔记「${argString(args, "title") ?? ""}」（${args.private ? "仅自己可见" : "公开"}，${accountName(args, "xiaohongshu")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xiaohongshu", context);
        let postTime: number | null = null;
        const rawTime = argString(args, "postTime");
        if (rawTime) {
          postTime = Date.parse(rawTime);
          if (!Number.isFinite(postTime)) throw new ToolError(`postTime 不是 ISO 8601 时间：${rawTime}`);
          if (postTime <= Date.now()) throw new ToolError("postTime 要晚于现在");
        }
        const videoPath = argString(args, "video");
        const coverPath = argString(args, "cover");
        const paths = Array.isArray(args.images) ? args.images.filter((p: unknown) => typeof p === "string") : [];
        if (!videoPath && paths.length === 0) throw new ToolError("需要 images（图文）或 video（视频）");
        const draft: xhsWeb.XhsDraft = {
          title: requireString(args, "title"), desc: argString(args, "desc") ?? "",
          images: videoPath ? [] : paths.map(localFile), video: videoPath ? localFile(videoPath) : null,
          cover: videoPath && coverPath ? localFile(coverPath) : null,
          isPrivate: argBool(args, "private") ?? false, postTime, dryRun: argBool(args, "dryRun") === true,
        };
        return withAccount(summary, "xhs_publish_note", async () => {
          const result = await xhsWeb.publish(summary.account, draft);
          if (result.dryRun) return { dryRun: true, ok: true, type: draft.video ? "video" : "normal", files: draft.video ? [draft.video, draft.cover].filter(Boolean) : draft.images };
          const noteId = result.noteId;
          return { noteId, url: noteId ? `https://www.xiaohongshu.com/explore/${noteId}` : null, private: draft.isPrivate, postTime: iso(draft.postTime) };
        });
      },
    },
    setVisibility("xiaohongshu", "xhs_set_note_visibility", "noteId"),
    deletePost("xiaohongshu", "xhs_delete_note", "noteId"),
  ];
}

// MARK: - 抖音

function douyin(): Tool[] {
  return [
    listPosts("douyin", "douyin_list_videos", "已发表作品：标题、类型、可见性、发布时间、播放 / 点赞 / 评论 / 分享 / 收藏数、完播率"),
    {
      name: "douyin_metrics_history",
      description: "创作者数据中心逐日指标（播放量、净增粉丝、点赞、主页访问等），按日期升序",
      kind: "read", platform: "douyin",
      properties: { ...accountParam, days: intParam("最近几天，默认 30") }, required: [],
      run: async (args, context) => {
        const summary = resolve(args, "douyin", context);
        const history = await withAccount(summary, "douyin_metrics_history", () => ADAPTERS.douyin.fetchMetricHistory!(summary.account));
        const days = Math.max(1, argInt(args, "days") ?? 30);
        return Object.keys(history).sort().slice(-days).map((day) => ({ day, metrics: history[day] }));
      },
    },
    {
      name: "douyin_publish",
      description: "发布抖音图文或视频：在账号自己的后台浏览器页里按创作者中心网页操作（上传图片或视频、填标题文案、选可见范围、点发布），不显示窗口。"
        + "发图文给 images（本机图片绝对路径，按顺序，首图作封面）；发视频给 video（本机视频绝对路径，封面是视频第一帧），两者给一个。"
        + "title 标题可选（图文最多 20 字、视频最多 30 字）；desc 文案；visibility 为 private / friends / public，默认 private。"
        + "dryRun 为 true 时填好表单但不点发布。暂不支持话题 / @、定时发布。失败时错误里有失败步骤",
      kind: "write", platform: "douyin",
      properties: {
        ...accountParam,
        images: { type: "array", items: { type: "string" }, description: "本机图片绝对路径，按顺序（发图文）" },
        video: strParam("本机视频绝对路径（发视频）"),
        title: strParam("作品标题，可选，图文最多 20 字、视频最多 30 字"), desc: strParam("作品文案"),
        visibility: { type: "string", enum: ["private", "friends", "public"], description: "谁可以看：private 仅自己 / friends 好友 / public 公开，默认 private" },
        dryRun: boolParam("true = 填好表单不发布"),
      },
      required: [],
      summary: (args) => {
        const visibility = ({ public: "公开", friends: "好友可见" } as Record<string, string>)[argString(args, "visibility") ?? ""] ?? "仅自己可见";
        return `发布抖音${argString(args, "video") ? "视频" : "图文"}「${(argString(args, "desc") ?? argString(args, "title") ?? "").slice(0, 20)}」（${visibility}，${accountName(args, "douyin")}）`;
      },
      run: async (args, context) => {
        const summary = resolve(args, "douyin", context);
        const paths = Array.isArray(args.images) ? args.images.filter((p: unknown) => typeof p === "string") : [];
        const video = argString(args, "video");
        if (video && paths.length > 0) throw new ToolError("images 和 video 只给一个");
        if (!video && paths.length === 0) throw new ToolError("需要 images（本机图片绝对路径）或 video（本机视频绝对路径）");
        const visibility = (argString(args, "visibility") ?? "private") as douyinPublish.Visibility;
        if (!["private", "friends", "public"].includes(visibility)) throw new ToolError("visibility 只能是 private / friends / public");
        const result = await withAccount(summary, "douyin_publish", () => douyinPublish.publish(summary.account, {
          images: paths.map(localFile), video: video ? localFile(video) : null, title: argString(args, "title"), desc: argString(args, "desc"),
          visibility, dryRun: argBool(args, "dryRun") === true,
        }));
        const kind = video ? "video" : "note";
        return result.itemId ? { awemeId: result.itemId, url: `https://www.douyin.com/${kind}/${result.itemId}`, visibility: result.visibility } : result;
      },
    },
    setVisibility("douyin", "douyin_set_visibility", "awemeId"),
    deletePost("douyin", "douyin_delete_video", "awemeId"),
  ];
}

// MARK: - 闲鱼

function xianyuTools(): Tool[] {
  return [
    listPosts("xianyu", "xianyu_list_items", "自己的商品：标题、价格（extra）、状态、浏览 / 想要数（列表接口给多少记多少）"),
    {
      name: "xianyu_list_orders",
      description: "卖出的订单：商品、状态、买家、数量、金额、是否退款中、是否待发货",
      kind: "read", platform: "xianyu",
      properties: { ...accountParam, page: intParam("页码，从 1 开始，默认 1") }, required: [],
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        return withAccount(summary, "xianyu_list_orders", () => xianyu.soldOrders(summary.account, Math.max(1, argInt(args, "page") ?? 1)));
      },
    },
    {
      name: "xianyu_search",
      description: "搜索闲鱼商品（用该账号的登录态）：标题、价格、卖家、城市、想要数、链接",
      kind: "read", platform: "xianyu",
      properties: { keyword: strParam("关键词"), page: intParam("页码，从 1 开始，默认 1"), accountId: strParam("用哪个账号搜；只有一个可用账号时可省略") },
      required: ["keyword"],
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        return withAccount(summary, "xianyu_search", () => xianyu.search(summary.account, requireString(args, "keyword"), Math.max(1, argInt(args, "page") ?? 1)));
      },
    },
    {
      name: "xianyu_delist_item",
      description: "下架自己的商品（闲鱼不支持用接口重新上架）",
      kind: "write", platform: "xianyu",
      properties: { ...accountParam, itemId: strParam("商品 id") }, required: ["itemId"],
      summary: (args) => `下架闲鱼商品 ${argString(args, "itemId") ?? ""}（${accountName(args, "xianyu")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        const itemId = requireString(args, "itemId");
        const known = await listXianyuManageItems(summary.account.id, true).catch(() => []);
        const item = known.find((row) => row.id === itemId);
        await withAccount(summary, "xianyu_delist_item", () => delistXianyuItem(summary.account.id, summary.account, item ?? { id: itemId, title: "已下架商品", coverUrl: null, price: null, status: "offShelf" }));
        return { itemId, delisted: true };
      },
    },
    // 下面这些是口袋工坊「闲鱼助手」用的（amux 手机白名单里开放）
    {
      name: "xianyu_assistant_status",
      description: "每个闲鱼号的客服状态：客服窗口在不在跑、登录失效没有、自动回复和 bp 回复开没开、今天收到 / 自动回 / 交给你 / 亲自回 / 失败条数、中介待办几件",
      kind: "read", platform: "xianyu", properties: {}, required: [],
      run: async () => ({ accounts: xianyuPhone.xianyuPhoneStatus() }),
    },
    {
      name: "xianyu_items",
      description: "这个闲鱼号的在售商品：标题、价格、封面、资料写没写（hasProfile）、是不是 fork 来的中介商品（fork）。refresh 为 true 时不用缓存",
      kind: "read", platform: "xianyu",
      properties: { ...accountParam, refresh: boolParam("true = 重新拉，不用缓存") }, required: [],
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        return { items: await withAccount(summary, "xianyu_items", () => xianyuPhone.xianyuPhoneItems(summary.account.id, argBool(args, "refresh") === true)) };
      },
    },
    {
      name: "xianyu_set_auto_reply",
      description: "开关闲鱼自动回复（enabled）和 bp 回复（bp），不传的不变；打开自动回复时客服窗口在后台开起来",
      kind: "write", platform: "xianyu",
      properties: { ...accountParam, enabled: boolParam("自动回复开关"), bp: boolParam("bp 回复开关") }, required: [],
      summary: (args) => `改闲鱼自动回复开关（${accountName(args, "xianyu")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        return xianyuPhone.setXianyuAutoReply(summary.account.id, { enabled: argBool(args, "enabled") ?? undefined, bp: argBool(args, "bp") ?? undefined });
      },
    },
    {
      name: "xianyu_fork_read",
      description: "读要 fork 的闲鱼商品（分享文案、商品链接或商品 ID 都行）：返回 source（原商品）、draft（按中介设置加好价的草稿）、risks（货源风险提醒）",
      kind: "read", platform: "xianyu",
      properties: { ...accountParam, link: strParam("分享文案 / 链接 / 商品 ID") }, required: ["link"],
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        return withAccount(summary, "xianyu_fork_read", () => xianyuPhone.prepareFork(summary.account, requireString(args, "link")));
      },
    },
    {
      name: "xianyu_fork_rewrite",
      description: "用 bp 按你的说话风格改写 fork 商品的标题和描述。后台跑，返回 jobId，用 xianyu_job 查结果（{ title, desc }）",
      kind: "read", platform: "xianyu",
      properties: { ...accountParam, source: objParam("xianyu_fork_read 返回的 source") }, required: ["source"],
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        if (!args.source || typeof args.source !== "object") throw new ToolError("缺少参数 source");
        return { jobId: xianyuPhone.startForkRewrite(summary.account, args.source as ForkSource) };
      },
    },
    {
      name: "xianyu_fork_publish",
      description: "把 fork 草稿发到这个闲鱼号（公开在售）。source 是原商品（itemId / sellerId / seller），draft 是草稿，images 是要发的图（默认原商品全部图）。"
        + "后台跑，返回 jobId，用 xianyu_job 查结果（{ itemId, warnings }）",
      kind: "write", platform: "xianyu",
      properties: { ...accountParam, source: objParam("原商品"), draft: objParam("草稿：title / desc / price / skus / delivery"), images: { type: "array", items: { type: "string" }, description: "图片地址，第一张做主图" } },
      required: ["source", "draft"],
      summary: (args) => `在闲鱼发布 fork 商品「${String((args.draft as { title?: string } | undefined)?.title ?? "").slice(0, 20)}」（${accountName(args, "xianyu")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        const source = args.source as ForkSource | undefined;
        const draft = args.draft as ForkDraft | undefined;
        if (!source?.itemId || !draft?.title) throw new ToolError("缺少 source 或 draft");
        const images = Array.isArray(args.images) && args.images.length > 0 ? args.images.map(String) : (source.images ?? []).map((image) => image.url);
        return { jobId: xianyuPhone.startForkPublish(summary.account, { source: { itemId: source.itemId, sellerId: source.sellerId, seller: source.seller }, draft, images }) };
      },
    },
    {
      name: "xianyu_job",
      description: "查 xianyu_fork_rewrite / xianyu_fork_publish 的后台任务：state 是 running / done / failed，done 带 result，failed 带 error",
      kind: "read", platform: "xianyu",
      properties: { jobId: strParam("任务号") }, required: ["jobId"],
      run: async (args) => xianyuPhone.jobStatus(requireString(args, "jobId")) ?? { state: "missing", error: "任务不在了（薯薯重启过，或者超过 30 分钟）" },
    },
    {
      name: "xianyu_broker_overview",
      description: "闲鱼中介：待办（去付款 / 分类 / 要你处理 / 转问超时 / 库存不足）、fork 来的商品和每档货源、订单（含收到的货）",
      kind: "read", platform: "xianyu",
      properties: { ...accountParam }, required: [],
      run: async (args, context) => brokerOverview(resolve(args, "xianyu", context).account.id),
    },
    {
      name: "xianyu_broker_action",
      description: "处理中介待办：paid = 我在原卖家那里付好了；reusable / once / unsure = 第一单收到的货能重复发 / 一次性的码 / 不确定；resolved = 要你处理的单处理好了",
      kind: "write", platform: "xianyu",
      properties: { ...accountParam, orderId: strParam("订单号"), action: strParam("paid / reusable / once / unsure / resolved") },
      required: ["orderId", "action"],
      summary: (args) => `中介订单 ${argString(args, "orderId") ?? ""}：${argString(args, "action") ?? ""}（${accountName(args, "xianyu")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xianyu", context);
        const action = requireString(args, "action");
        if (!["paid", "reusable", "once", "unsure", "resolved"].includes(action)) throw new ToolError("action 只能是 paid / reusable / once / unsure / resolved");
        xianyuPhone.brokerPhoneAction(summary.account.id, requireString(args, "orderId"), action as xianyuPhone.BrokerPhoneAction);
        return { ok: true };
      },
    },
  ];
}

// MARK: - 视频号

function channelsTools(): Tool[] {
  return [
    listPosts("channels", "channels_list_posts", "已发表的视频（每页 20 条，用 nextCursor 翻页）：描述、短标题、发表时间、播放 / 点赞 / 评论 / 转发 / 收藏数、完播率"),
    {
      name: "channels_publish",
      description: "发表视频号视频：在账号自己的后台浏览器页里按视频号助手网页操作（上传视频、填描述和短标题、位置选不显示、点发表），不显示窗口。"
        + "网页没有「仅自己可见」，发出去就是公开的。video 为本机视频绝对路径；desc 描述，可带 #话题；shortTitle 短标题可选，6–16 个字。"
        + "默认声明原创（勾选并同意《原创声明须知》），original 传 false 不声明。"
        + "dryRun 为 true 时上传并填好表单但不点发表。失败时错误里有失败步骤",
      kind: "write", platform: "channels",
      properties: {
        ...accountParam,
        video: strParam("本机视频绝对路径"), desc: strParam("视频描述，可带 #话题"),
        shortTitle: strParam("短标题，可选，6–16 个字"), original: boolParam("声明原创，默认 true"),
        dryRun: boolParam("true = 填好表单不发表"),
      },
      required: ["video", "desc"],
      summary: (args) => `发表视频号视频「${(argString(args, "shortTitle") ?? argString(args, "desc") ?? "").slice(0, 20)}」（公开，${channelsPublish.wantsOriginal({ original: argBool(args, "original") }) ? "原创，" : ""}${accountName(args, "channels")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "channels", context);
        const shortTitle = argString(args, "shortTitle")?.trim() || null;
        if (shortTitle && ([...shortTitle].length < 6 || [...shortTitle].length > 16)) throw new ToolError("shortTitle 要 6–16 个字");
        return withAccount(summary, "channels_publish", () => channelsPublish.publish(summary.account, {
          video: localFile(requireString(args, "video")), desc: requireString(args, "desc"), shortTitle,
          original: channelsPublish.wantsOriginal({ original: argBool(args, "original") }),
          dryRun: argBool(args, "dryRun") === true,
        }));
      },
    },
    {
      name: "channels_get_overview", description: "读取视频号当前账号的 ID、昵称、视频数与关注者数",
      kind: "read", platform: "channels",
      properties: { accountId: strParam("视频号账号 id；只有一个可用账号时可省略") }, required: [],
      run: async (args, context) => {
        const summary = resolve(args, "channels", context);
        const profile = await withAccount(summary, "channels_get_overview", () => channels.overview(summary.account));
        return {
          accountId: summary.account.id, nickname: profile.nickname, channelId: profile.handle,
          videoCount: profile.metrics.posts ?? null, followers: profile.metrics.followers ?? null,
        };
      },
    },
  ];
}


// MARK: - 微博

function weiboTools(): Tool[] {
  return [
    listPosts("weibo", "weibo_list_posts", "自己的微博（每页 20 条，从新到旧）：正文、发布时间、转发 / 评论 / 点赞数"),
    {
      name: "weibo_publish",
      description: "发一条微博。visibility 为 public 公开 / private 仅自己可见 / friends 好友圈，默认 public。"
        + `带图传 images（本机图片绝对路径，按顺序，1–${weiboVideo.IMAGES_MAX} 张）：在账号的后台页里按发博框操作（选图 → 等每张传完 → 写正文 → 可见范围 → 发送），此时 visibility 只能 public / private。`
        + "视频用 weibo_publish_video；暂不支持定时发布；dryRun 为 true 时只校验正文和图片，不发请求",
      kind: "write", platform: "weibo",
      properties: {
        ...accountParam, text: strParam("微博正文"),
        images: { type: "array", items: { type: "string" }, description: `本机图片绝对路径，按顺序，最多 ${weiboVideo.IMAGES_MAX} 张` },
        visibility: { type: "string", enum: ["public", "private", "friends"], description: "可见范围，默认 public" },
        dryRun: boolParam("true = 只校验不发布"),
      },
      required: ["text"],
      summary: (args) => `发${Array.isArray(args.images) && args.images.length ? `带 ${args.images.length} 张图的` : ""}微博「${(argString(args, "text") ?? "").slice(0, 24)}」（${({ public: "公开", private: "仅自己可见", friends: "好友圈" } as Record<string, string>)[argString(args, "visibility") ?? "public"]}，${accountName(args, "weibo")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "weibo", context);
        const text = requireString(args, "text");
        const visibility = argString(args, "visibility") ?? "public";
        if (!["public", "private", "friends"].includes(visibility)) throw new ToolError("visibility 只能是 public / private / friends");
        const images = Array.isArray(args.images) ? args.images.filter((p: unknown): p is string => typeof p === "string") : [];
        if (images.length) {
          if (visibility === "friends") throw new ToolError("带图的微博 visibility 只能是 public / private");
          const draft = { text, images, isPrivate: visibility === "private", dryRun: argBool(args, "dryRun") === true };
          const result = await withAccount(summary, "weibo_publish", () => weiboVideo.publishImages(summary.account, draft));
          return { mid: result.mid, url: result.url, visibility, images: result.images, ...(result.dryRun ? { dryRun: true, ok: true } : {}) };
        }
        if (argBool(args, "dryRun") === true) return { dryRun: true, ok: true, textLength: [...text].length, visibility };
        const result = await withAccount(summary, "weibo_publish", () => weibo.publish(summary.account, {
          text, visible: visibility === "private" ? 1 : visibility === "friends" ? 6 : 0,
        }));
        return { mid: result.mid, mblogid: result.mblogid, url: result.url, visibility };
      },
    },
    {
      name: "weibo_publish_video",
      description: `发视频微博：在账号的后台页里按微博首页发博框操作（选视频 → 等传完 → 写正文 → 可见范围 → 发送）。video 本机视频绝对路径；`
        + `text 正文（1–${weiboVideo.TEXT_MAX} 字，可带 #话题#）；visibility 为 public / private（仅自己可见），默认 public；dryRun 为 true 只校验。`
        + "视频微博发出时不回 id，发完会在自己的列表里按正文找，找到就返回 mid 和链接",
      kind: "write", platform: "weibo",
      properties: {
        ...accountParam, video: strParam("本机视频绝对路径"), text: strParam("微博正文"),
        visibility: { type: "string", enum: ["public", "private"], description: "可见范围，默认 public" },
        dryRun: boolParam("true = 只校验不发布"),
      },
      required: ["video", "text"],
      summary: (args) => `发视频微博「${(argString(args, "text") ?? "").slice(0, 24)}」（${argString(args, "visibility") === "private" ? "仅自己可见" : "公开"}，${accountName(args, "weibo")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "weibo", context);
        const visibility = argString(args, "visibility") ?? "public";
        if (!["public", "private"].includes(visibility)) throw new ToolError("visibility 只能是 public / private");
        const draft: weiboVideo.WeiboVideoDraft = {
          text: requireString(args, "text"), video: localFile(requireString(args, "video")),
          isPrivate: visibility === "private", dryRun: argBool(args, "dryRun") === true,
        };
        try {
          weiboVideo.checkVideoDraft(draft);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        return withAccount(summary, "weibo_publish_video", () => weiboVideo.publishVideo(summary.account, draft));
      },
    },
    deletePost("weibo", "weibo_delete_post", "mid"),
    {
      name: "weibo_search",
      description: "用当前账号在微博实时搜索（和 App 里「实时」一样，从新到旧，每页约 10 条）：别人的微博正文、作者和粉丝数、发布时间、评论 / 转发 / 点赞数、链接、mid（评论用）",
      kind: "read", platform: "weibo",
      properties: { ...accountParam, query: strParam("搜索词，如「小红书封号」"), page: intParam("第几页，默认 1") },
      required: ["query"],
      run: async (args, context) => {
        const summary = resolve(args, "weibo", context);
        const page = Math.max(1, argInt(args, "page") ?? 1);
        const posts = await withAccount(summary, "weibo_search", () => weibo.search(summary.account, requireString(args, "query"), page));
        return { posts };
      },
    },
    {
      name: "weibo_comment",
      description: "在一条微博下发评论（以当前账号的名义公开发出，不可撤回的写操作）。mid 来自 weibo_search / weibo_list_posts",
      kind: "write", platform: "weibo",
      properties: { ...accountParam, mid: strParam("微博 mid"), text: strParam("评论正文") },
      required: ["mid", "text"],
      summary: (args) => `在微博 ${argString(args, "mid") ?? ""} 下评论「${(argString(args, "text") ?? "").slice(0, 24)}」（${accountName(args, "weibo")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "weibo", context);
        const result = await withAccount(summary, "weibo_comment", () => weibo.comment(summary.account, requireString(args, "mid"), requireString(args, "text")));
        return { mid: requireString(args, "mid"), commentId: result.commentId };
      },
    },
  ];
}

// MARK: - 今日头条

function toutiaoTools(): Tool[] {
  return [
    listPosts("toutiao", "toutiao_list_posts", "头条号的图文文章（每页 20 条，含草稿 / 审核中）：标题、摘要、状态、发布时间、阅读 / 展现 / 点赞 / 评论数"),
    {
      name: "toutiao_publish",
      description: `发今日头条图文文章：在账号后台页里提交，页面风控 SDK 自动签名。title 标题（${toutiao.TITLE_MIN}–${toutiao.TITLE_MAX} 字）；`
        + "content 正文，HTML 或纯文本（纯文本按空行分段）；cover 可选本机封面图（jpg / jpeg / png / webp，≤10MB）；"
        + "draft 为 true 只存草稿（默认 false，会提交并进入审核）；dryRun 为 true 只校验参数和文件，不开页面。"
        + "正文里不要放外链图片：头条只接受它自己 CDN 上的图，外链会让整篇发布失败",
      kind: "write", platform: "toutiao",
      properties: {
        ...accountParam, title: strParam(`标题，${toutiao.TITLE_MIN}–${toutiao.TITLE_MAX} 字`),
        content: strParam("正文，HTML 或纯文本"), cover: strParam("本机封面图绝对路径，可选"),
        draft: boolParam("true = 只存草稿，不提交审核"), dryRun: boolParam("true = 只校验"),
      },
      required: ["title", "content"],
      summary: (args) => `${args.draft === true ? "存头条草稿" : "发布头条文章"}「${(argString(args, "title") ?? "").slice(0, 24)}」（${accountName(args, "toutiao")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "toutiao", context);
        const coverPath = argString(args, "cover");
        const draft: toutiao.ToutiaoDraft = {
          title: requireString(args, "title"),
          content: requireString(args, "content"),
          cover: coverPath ? localFile(coverPath) : null,
          draft: argBool(args, "draft") === true,
          dryRun: argBool(args, "dryRun") === true,
        };
        try {
          toutiao.checkDraft(draft);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        const result = await withAccount(summary, "toutiao_publish", () => toutiao.publish(summary.account, draft));
        return {
          ...result, title: draft.title.trim(), draft: draft.draft,
          titleLength: [...draft.title.trim()].length,
        };
      },
    },
  ];
}

function toutiaoVideoTool(): Tool {
  return {
    name: "toutiao_publish_video",
    description: `发今日头条视频（西瓜视频上传页，头条和西瓜都能看）：在账号的后台页里按网页操作。video 本机视频绝对路径；title 标题（1–${toutiaoVideo.VIDEO_TITLE_MAX} 字）；`
      + `declare 作品声明，可选 ${Object.keys(toutiaoVideo.DECLARATIONS).join(" / ")}；dryRun 为 true 只校验。`
      + "头条视频没有仅自己可见：发出去就是公开的，要过审核（约 1 小时）；封面用视频里的一帧",
    kind: "write", platform: "toutiao",
    properties: {
      ...accountParam, video: strParam("本机视频绝对路径"), title: strParam("标题"),
      declare: strParam("作品声明，可选"), dryRun: boolParam("true = 只校验"),
    },
    required: ["video", "title"],
    summary: (args) => `发头条视频「${(argString(args, "title") ?? "").slice(0, 24)}」（公开，${accountName(args, "toutiao")}）`,
    run: async (args, context) => {
      const summary = resolve(args, "toutiao", context);
      const draft: toutiaoVideo.ToutiaoVideoDraft = {
        title: requireString(args, "title"), video: localFile(requireString(args, "video")),
        declare: argString(args, "declare") ?? null, dryRun: argBool(args, "dryRun") === true,
      };
      try {
        toutiaoVideo.checkVideoDraft(draft);
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : String(error));
      }
      return withAccount(summary, "toutiao_publish_video", () => toutiaoVideo.publishVideo(summary.account, draft));
    },
  };
}

// MARK: - 微信公众号

function wechatMpTools(): Tool[] {
  return [
    listPosts("wechat_mp", "wechat_mp_list_posts", "公众号的发表记录（每页 10 条，一次发表多篇时每篇一条）：标题、摘要、封面、链接、发表时间、阅读 / 点赞 / 分享数"),
    {
      name: "wechat_mp_publish",
      description: `发公众号图文文章：先存草稿（封面上传、自动裁 2.35:1 和 1:1），publish 为 true 再在后台点「发表」。title 标题（1–${wechatMp.TITLE_MAX} 字）；`
        + "content 正文，HTML 或纯文本（纯文本按空行分段），HTML 里 <img src=\"/本机绝对路径\"> 的图片会先传到公众号图床再换地址；cover 本机封面图（jpg / png / gif / bmp，≤10MB，发表必须有）；author、digest（摘要，≤120 字）可选；"
        + "publish 默认 false 只存草稿；notify 发表时是否群发通知关注用户（默认 true，订阅号一天一次）；dryRun 为 true 只校验参数和文件。"
        + "发表最后一步要「微信验证」：会弹出后台页，等管理员用手机微信扫码（最多 10 分钟），没扫文章留在草稿箱",
      kind: "write", platform: "wechat_mp",
      properties: {
        ...accountParam, title: strParam(`标题，1–${wechatMp.TITLE_MAX} 字`), content: strParam("正文，HTML 或纯文本"),
        cover: strParam("本机封面图绝对路径；发表必须有"), author: strParam("作者，可选"), digest: strParam("摘要，可选，≤120 字；不填自动取正文开头"),
        publish: boolParam("true = 存完草稿接着发表（要管理员扫码）"), notify: boolParam("发表时群发通知关注用户，默认 true"),
        dryRun: boolParam("true = 只校验"),
      },
      required: ["title", "content"],
      summary: (args) => `${args.publish === true ? "发表公众号文章" : "存公众号草稿"}「${(argString(args, "title") ?? "").slice(0, 24)}」（${accountName(args, "wechat_mp")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "wechat_mp", context);
        const coverPath = argString(args, "cover");
        const draft: wechatMp.MpDraft = {
          title: requireString(args, "title"),
          content: requireString(args, "content"),
          author: argString(args, "author") ?? null,
          digest: argString(args, "digest") ?? null,
          cover: coverPath ? localFile(coverPath) : null,
          publish: argBool(args, "publish") === true,
          notify: argBool(args, "notify") !== false,
          dryRun: argBool(args, "dryRun") === true,
        };
        try {
          wechatMp.checkDraft(draft);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        const result = await withAccount(summary, "wechat_mp_publish", () => wechatMp.publish(summary.account, draft));
        return { ...result, title: draft.title.trim() };
      },
    },
  ];
}

// MARK: - Threads

function threadsTools(): Tool[] {
  return [
    listPosts("threads", "threads_list_posts", "自己发表的 Threads 帖子（每页 10 条）：正文、发布时间、点赞 / 回复 / 转发 / 引用数"),
    {
      name: "threads_publish",
      description: "发布 Threads 帖子：纯文字，或带 images（本机图片绝对路径，多张走轮播）/ video（本机视频绝对路径）。"
        + "caption 为正文；replyControl 谁可以回复；topic 可选已有话题名。dryRun 为 true 时只校验参数，不上传不发布",
      kind: "write", platform: "threads",
      properties: {
        ...accountParam, caption: strParam("帖子正文"),
        images: { type: "array", items: { type: "string" }, description: "本机图片绝对路径，多张走轮播" },
        video: strParam("本机视频绝对路径（传了就发视频，忽略 images）"),
        replyControl: { type: "string", enum: ["everyone", "accounts_you_follow", "mentioned_only"], description: "谁可以回复，默认 everyone" },
        topic: strParam("话题名，可选"),
        dryRun: boolParam("true = 只校验参数"),
      },
      required: ["caption"],
      summary: (args) => `发 Threads「${(argString(args, "caption") ?? "").slice(0, 24)}」（${accountName(args, "threads")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "threads", context);
        const caption = requireString(args, "caption");
        const video = argString(args, "video");
        const images = Array.isArray(args.images) ? args.images.filter((item: unknown) => typeof item === "string") : [];
        if (video && images.length > 0) throw new ToolError("images 和 video 只能传一个");
        const replyControl = (argString(args, "replyControl") ?? "everyone") as threads.ThreadsDraft["replyControl"];
        if (!["everyone", "accounts_you_follow", "mentioned_only"].includes(replyControl)) throw new ToolError("replyControl 不合法");
        const media = video ? [localFile(video)] : images.map(localFile);
        if (argBool(args, "dryRun") === true) return { dryRun: true, ok: true, type: video ? "video" : media.length > 1 ? "carousel" : media.length ? "image" : "text", files: media };
        const result = await withAccount(summary, "threads_publish", () => threads.publish(summary.account, {
          caption, media, mediaType: video ? "video" : "image", replyControl, topic: argString(args, "topic"),
        }));
        return { pk: result.pk, code: result.code, url: result.url };
      },
    },
    deletePost("threads", "threads_delete_post", "pk"),
    {
      name: "threads_search",
      description: "用当前账号搜索 Threads 帖子：正文、作者、点赞 / 回复数、链接",
      kind: "read", platform: "threads",
      properties: { ...accountParam, query: strParam("关键词") }, required: ["query"],
      run: async (args, context) => {
        const summary = resolve(args, "threads", context);
        const result = await withAccount(summary, "threads_search", () => threads.search(summary.account, requireString(args, "query")));
        return { posts: result.posts.map(postJSON) };
      },
    },
  ];
}

// MARK: - 快手

function kuaishouTools(): Tool[] {
  return [
    listPosts("kuaishou", "kuaishou_list_posts", "创作者中心的全部作品：标题、发布时间、播放 / 点赞 / 评论数"),
    {
      name: "kuaishou_publish",
      description: "发快手视频：走创作者中心协议（预上传 → 二进制上传 → finish → submit），不显示浏览器窗口。"
        + "video 为本机视频绝对路径；caption 标题；visibility 为 public / private / friends，默认 private；"
        + "publishAt 传 ISO 8601 时间为定时发布。dryRun 为 true 时只校验文件，不上传不发布",
      kind: "write", platform: "kuaishou",
      properties: {
        ...accountParam, video: strParam("本机视频绝对路径"), caption: strParam("标题"),
        visibility: { type: "string", enum: ["public", "private", "friends"], description: "可见范围，默认 private" },
        publishAt: strParam("定时发布时间，ISO 8601；不传立即发布"),
        dryRun: boolParam("true = 只校验文件"),
      },
      required: ["video", "caption"],
      summary: (args) => `发快手视频「${(argString(args, "caption") ?? "").slice(0, 24)}」（${({ public: "公开", private: "仅自己可见", friends: "仅好友" } as Record<string, string>)[argString(args, "visibility") ?? "private"]}，${accountName(args, "kuaishou")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "kuaishou", context);
        const video = localFile(requireString(args, "video"));
        const visibility = (argString(args, "visibility") ?? "private") as kuaishou.KuaishouDraft["visibility"];
        if (!["public", "private", "friends"].includes(visibility)) throw new ToolError("visibility 只能是 public / private / friends");
        let publishAt: number | null = null;
        const raw = argString(args, "publishAt");
        if (raw) {
          const time = Date.parse(raw);
          if (!Number.isFinite(time)) throw new ToolError(`publishAt 不是 ISO 8601 时间：${raw}`);
          if (time <= Date.now()) throw new ToolError("publishAt 要晚于现在");
          publishAt = time;
        }
        const info = statSync(video).size;
        const result = await withAccount(summary, "kuaishou_publish", () => kuaishou.publish(summary.account, {
          video, caption: requireString(args, "caption"), visibility, publishAt, dryRun: argBool(args, "dryRun") === true,
        }));
        return { ...result, bytes: info, visibility };
      },
    },
  ];
}

// MARK: - 哔哩哔哩

function bilibiliTools(): Tool[] {
  return [
    listPosts("bilibili", "bilibili_list_posts", "创作中心的稿件（每页 20 条，含审核中 / 退回）：标题、简介、状态、发布时间、播放 / 点赞 / 评论 / 弹幕 / 收藏 / 投币 / 分享数"),
    {
      name: "bilibili_publish",
      description: "投稿 B 站视频：走网页投稿协议（preupload → upos 分片上传 → 封面 → add/v3），不显示浏览器窗口。"
        + `video 为本机视频绝对路径；title 标题（≤${bilibili.TITLE_MAX} 字）；tags 标签 1–${bilibili.TAG_MAX} 个（每个 ≤${bilibili.TAG_LENGTH_MAX} 字）；`
        + `desc 简介（≤${bilibili.DESC_MAX} 字）；tid 分区 id，默认 21（生活 · 日常）；cover 本机封面图（jpg / png / webp），不传由平台取帧；`
        + "source 转载来源，传了按转载投稿，否则自制；visibility 为 public / private（仅自己可见），默认 private；"
        + "publishAt 传 ISO 8601 时间为定时发布（2 小时后、15 天内）。投稿后要过审核才对外可见。dryRun 为 true 时只校验参数和文件，不上传不投稿",
      kind: "write", platform: "bilibili",
      properties: {
        ...accountParam, video: strParam("本机视频绝对路径"), title: strParam("标题"),
        tags: { type: "array", items: { type: "string" }, description: "标签，1–10 个" },
        desc: strParam("简介，可选"), tid: intParam("分区 id，默认 21（生活 · 日常）"),
        cover: strParam("本机封面图绝对路径，可选"), source: strParam("转载来源（链接或说明）；传了就是转载"),
        visibility: { type: "string", enum: ["public", "private"], description: "可见范围，默认 private" },
        publishAt: strParam("定时发布时间，ISO 8601；不传立即发布"),
        dryRun: boolParam("true = 只校验"),
      },
      required: ["video", "title", "tags"],
      summary: (args) => `投稿 B 站视频「${(argString(args, "title") ?? "").slice(0, 24)}」（${argString(args, "visibility") === "public" ? "公开" : "仅自己可见"}，${accountName(args, "bilibili")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "bilibili", context);
        const video = localFile(requireString(args, "video"));
        const visibility = (argString(args, "visibility") ?? "private") as bilibili.BilibiliDraft["visibility"];
        if (!["public", "private"].includes(visibility)) throw new ToolError("visibility 只能是 public / private");
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((item: unknown) => typeof item === "string")
          : (argString(args, "tags") ?? "").split(/[,，]/);
        let publishAt: number | null = null;
        const raw = argString(args, "publishAt");
        if (raw) {
          publishAt = Date.parse(raw);
          if (!Number.isFinite(publishAt)) throw new ToolError(`publishAt 不是 ISO 8601 时间：${raw}`);
        }
        const coverPath = argString(args, "cover");
        const draft: bilibili.BilibiliDraft = {
          video, title: requireString(args, "title"), desc: argString(args, "desc") ?? "", tags,
          tid: argInt(args, "tid") ?? 21, cover: coverPath ? localFile(coverPath) : null,
          source: argString(args, "source"), visibility, publishAt, dryRun: argBool(args, "dryRun") === true,
        };
        try {
          bilibili.checkDraft(draft);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        const result = await withAccount(summary, "bilibili_publish", () => bilibili.publish(summary.account, draft));
        return { ...result, bytes: statSync(video).size, visibility, publishAt: iso(publishAt) };
      },
    },
  ];
}

// MARK: - YouTube

const YOUTUBE_VISIBILITY_LABEL: Record<youtubePublish.Visibility, string> = { public: "公开", unlisted: "不公开", private: "私享" };

function youtubeTools(): Tool[] {
  return [
    listPosts("youtube", "youtube_list_posts", "频道上传的视频（每页 30 条，从新到旧，含草稿 / 不公开 / 私享）：标题、说明、可见性（public / unlisted / private）、发布时间、链接、观看 / 点赞 / 评论数"),
    {
      name: "youtube_publish",
      description: "发布 YouTube 视频：在账号自己的后台浏览器页里按 YouTube Studio 网页操作（上传、填标题说明标签、选「不是面向儿童的内容」、选可见性、发布），不显示窗口。"
        + `video 为本机视频绝对路径；title 标题（≤${youtubePublish.TITLE_MAX} 字，不能有 < >）；desc 说明（≤${youtubePublish.DESC_MAX} 字）；`
        + `tags 标签（合计 ≤${youtubePublish.TAGS_TOTAL_MAX} 字）；visibility 为 public / unlisted / private，默认 public；`
        + "cover 本机缩略图（jpg / png，≤2 MB），频道没开通自定义缩略图时跳过（返回 coverSet false）。竖屏且 ≤3 分钟的视频会自动成为 Shorts。"
        + "会等文件传完再发布，大文件要等很久；返回 videoId 和 url。dryRun 为 true 时只校验参数和文件，不打开 Studio。失败时错误里有失败步骤",
      kind: "write", platform: "youtube",
      properties: {
        ...accountParam, video: strParam("本机视频绝对路径"), title: strParam("标题"), desc: strParam("说明，可选"),
        tags: { type: "array", items: { type: "string" }, description: "标签，可选" },
        visibility: { type: "string", enum: youtubePublish.VISIBILITIES, description: "可见性，默认 public" },
        cover: strParam("本机缩略图绝对路径，可选"),
        dryRun: boolParam("true = 只校验"),
      },
      required: ["video", "title"],
      summary: (args) => {
        const visibility = (argString(args, "visibility") ?? "public") as youtubePublish.Visibility;
        return `发布 YouTube 视频「${(argString(args, "title") ?? "").slice(0, 24)}」（${YOUTUBE_VISIBILITY_LABEL[visibility] ?? visibility}，${accountName(args, "youtube")}）`;
      },
      run: async (args, context) => {
        const summary = resolve(args, "youtube", context);
        const video = localFile(requireString(args, "video"));
        const visibility = (argString(args, "visibility") ?? "public") as youtubePublish.Visibility;
        if (!youtubePublish.VISIBILITIES.includes(visibility)) throw new ToolError("visibility 只能是 public / unlisted / private");
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((item: unknown) => typeof item === "string")
          : (argString(args, "tags") ?? "").split(/[,，]/);
        const coverPath = argString(args, "cover");
        const draft: youtubePublish.YoutubeDraft = {
          video, title: requireString(args, "title"), desc: argString(args, "desc") ?? "", tags, visibility,
          cover: coverPath ? localFile(coverPath) : null, dryRun: argBool(args, "dryRun") === true,
        };
        try {
          youtubePublish.checkDraft(draft);
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        const result = await withAccount(summary, "youtube_publish", () => youtubePublish.publish(summary.account, draft));
        return { ...result, bytes: statSync(video).size };
      },
    },
  ];
}

// MARK: - 网易小蜜蜂

function xiaomifengTools(): Tool[] {
  return [
    {
      name: "xiaomifeng_send_login_code",
      description: "给手机号发送网易小蜜蜂登录短信验证码（走 URS 协议，会真的发短信；同一号码频繁发送会触发频率限制）",
      kind: "write", platform: "xiaomifeng",
      properties: { phone: strParam("11 位手机号") }, required: ["phone"],
      summary: (args) => `给小蜜蜂账号 ${argString(args, "phone") ?? ""} 发送登录验证码`,
      run: async (args) => {
        const phone = requireString(args, "phone");
        if (!/^1\d{10}$/.test(phone)) throw new ToolError("手机号格式不对，应为 11 位国内手机号");
        return xiaomifeng.sendLoginCode(phone);
      },
    },
    {
      name: "xiaomifeng_login_code",
      description: "用手机号 + 短信验证码登录网易小蜜蜂：走 URS 协议换登录态，保存账号并立即检测。用户已经把验证码告诉你时用",
      kind: "write", platform: "xiaomifeng",
      properties: { phone: strParam("11 位手机号"), code: strParam("短信验证码") }, required: ["phone", "code"],
      summary: (args) => `用小蜜蜂账号 ${argString(args, "phone") ?? ""} 的验证码登录`,
      run: async (args) => {
        const phone = requireString(args, "phone");
        if (!/^1\d{10}$/.test(phone)) throw new ToolError("手机号格式不对，应为 11 位国内手机号");
        const account = await importXiaomifengLogin(phone, requireString(args, "code"));
        const summary = store.summary(account.id);
        return summary ? accountJSON(summary) : { accountId: account.id };
      },
    },
    listPosts("xiaomifeng", "xiaomifeng_list_posts", "自己的笔记（status 1）：正文、发布时间、点赞 / 评论 / 分享 / 收藏数"),
    {
      name: "xiaomifeng_feed",
      description: "小蜜蜂首页信息流：kind 为 discover 推荐 / follow 关注；size 默认 20，offset 翻页",
      kind: "read", platform: "xiaomifeng",
      properties: {
        ...accountParam, kind: { type: "string", enum: ["discover", "follow"], description: "discover 推荐 / follow 关注，默认 discover" },
        size: intParam("每页条数，默认 20"), offset: intParam("偏移量，默认 0"),
      },
      required: [],
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        const page = await withAccount(summary, "xiaomifeng_feed", () => xiaomifeng.feed(
          summary.account, argString(args, "kind") === "follow" ? "follow" : "discover",
          Math.min(50, Math.max(1, argInt(args, "size") ?? 20)), Math.max(0, argInt(args, "offset") ?? 0),
        ));
        return { posts: page.posts.map(postJSON), nextCursor: page.nextCursor };
      },
    },
    {
      name: "xiaomifeng_search",
      description: "搜小蜜蜂笔记：正文、发布时间、点赞 / 评论数；offset 翻页",
      kind: "read", platform: "xiaomifeng",
      properties: { ...accountParam, keyword: strParam("关键词"), offset: intParam("偏移量，默认 0") }, required: ["keyword"],
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        const page = await withAccount(summary, "xiaomifeng_search", () => xiaomifeng.search(
          summary.account, requireString(args, "keyword"), Math.max(0, argInt(args, "offset") ?? 0),
        ));
        return { posts: page.posts.map(postJSON), nextCursor: page.nextCursor };
      },
    },
    {
      name: "xiaomifeng_publish",
      description: "发小蜜蜂图文笔记：text 正文；images 本机图片绝对路径（按顺序，可空 = 纯文字）。"
        + "匿名 anonymous 默认 false。dryRun 为 true 时只校验，不上传不发布",
      kind: "write", platform: "xiaomifeng",
      properties: {
        ...accountParam, text: strParam("正文"),
        images: { type: "array", items: { type: "string" }, description: "本机图片绝对路径，按顺序" },
        anonymous: boolParam("true = 匿名发布"), dryRun: boolParam("true = 只校验"),
      },
      required: ["text"],
      summary: (args) => `发小蜜蜂笔记「${(argString(args, "text") ?? "").slice(0, 24)}」（${args.anonymous ? "匿名" : "公开"}，${accountName(args, "xiaomifeng")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        const images = Array.isArray(args.images) ? args.images.filter((item: unknown) => typeof item === "string").map(localFile) : [];
        const result = await withAccount(summary, "xiaomifeng_publish", () => xiaomifeng.publish(summary.account, {
          text: requireString(args, "text"), images, anonymous: argBool(args, "anonymous") === true, dryRun: argBool(args, "dryRun") === true,
        }));
        return { ...result, images: images.length };
      },
    },
    {
      name: "xiaomifeng_comments",
      description: "笔记评论列表：作者、正文、时间、点赞数；cursor 翻页",
      kind: "read", platform: "xiaomifeng",
      properties: { ...accountParam, noteId: strParam("笔记 id（list_posts 返回的 id）"), cursor: strParam("翻页游标") }, required: ["noteId"],
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        return withAccount(summary, "xiaomifeng_comments", () => xiaomifeng.comments(
          summary.account, requireString(args, "noteId"), argString(args, "cursor"),
        ));
      },
    },
    {
      name: "xiaomifeng_comment",
      description: "给笔记发评论（不可撤回的写操作）",
      kind: "write", platform: "xiaomifeng",
      properties: { ...accountParam, noteId: strParam("笔记 id"), text: strParam("评论正文") }, required: ["noteId", "text"],
      summary: (args) => `给小蜜蜂笔记 ${argString(args, "noteId") ?? ""} 评论「${(argString(args, "text") ?? "").slice(0, 20)}」`,
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        return withAccount(summary, "xiaomifeng_comment", () => xiaomifeng.comment(
          summary.account, requireString(args, "noteId"), requireString(args, "text"),
        ));
      },
    },
    {
      name: "xiaomifeng_like_note",
      description: "给笔记点赞（liked: true）或取消点赞（false）",
      kind: "write", platform: "xiaomifeng",
      properties: { ...accountParam, noteId: strParam("笔记 id"), liked: boolParam("true 点赞 / false 取消") },
      required: ["noteId", "liked"],
      summary: (args) => `${args.liked === false ? "取消点赞" : "点赞"}小蜜蜂笔记 ${argString(args, "noteId") ?? ""}`,
      run: async (args, context) => {
        const summary = resolve(args, "xiaomifeng", context);
        const liked = argBool(args, "liked");
        if (liked === null) throw new ToolError("缺少参数 liked");
        return withAccount(summary, "xiaomifeng_like_note", () => xiaomifeng.likeNote(
          summary.account, requireString(args, "noteId"), liked,
        ));
      },
    },
  ];
}

// MARK: - 最右

function zuiyouTools(): Tool[] {
  return [
    listPosts("zuiyou", "zuiyou_list_posts", "自己的动态：正文、发布时间、点赞 / 评论 / 分享数"),
    {
      name: "zuiyou_feed",
      description: "最右首页推荐流：正文、作者、点赞 / 评论数",
      kind: "read", platform: "zuiyou",
      properties: { ...accountParam, cursor: strParam("翻页游标（首页暂不分页，可省略）") }, required: [],
      run: async (args, context) => {
        const summary = resolve(args, "zuiyou", context);
        const page = await withAccount(summary, "zuiyou_feed", () => zuiyou.feed(summary.account, argString(args, "cursor")));
        return { posts: page.posts.map(postJSON), nextCursor: page.nextCursor };
      },
    },
    {
      name: "zuiyou_search",
      description: "搜最右动态：正文、作者、点赞 / 评论数",
      kind: "read", platform: "zuiyou",
      properties: { ...accountParam, keyword: strParam("关键词") }, required: ["keyword"],
      run: async (args, context) => {
        const summary = resolve(args, "zuiyou", context);
        const page = await withAccount(summary, "zuiyou_search", () => zuiyou.search(summary.account, requireString(args, "keyword")));
        return { posts: page.posts.map(postJSON), nextCursor: page.nextCursor };
      },
    },
    {
      name: "zuiyou_publish",
      description: "发最右动态：纯文字，或带一张 image（本机图片）或 video（本机视频）。video 需 width / height（默认 720×1280）。"
        + "dryRun 为 true 时只校验，不上传不发布",
      kind: "write", platform: "zuiyou",
      properties: {
        ...accountParam, text: strParam("正文"),
        image: strParam("本机图片绝对路径"), video: strParam("本机视频绝对路径"),
        width: intParam("视频宽，默认 720"), height: intParam("视频高，默认 1280"),
        dryRun: boolParam("true = 只校验"),
      },
      required: ["text"],
      summary: (args) => `发最右${args.video ? "视频" : args.image ? "图文" : "文字"}动态「${(argString(args, "text") ?? "").slice(0, 24)}」（${accountName(args, "zuiyou")}）`,
      run: async (args, context) => {
        const summary = resolve(args, "zuiyou", context);
        const image = argString(args, "image");
        const video = argString(args, "video");
        if (image && video) throw new ToolError("image 和 video 只能传一个");
        const result = await withAccount(summary, "zuiyou_publish", () => zuiyou.publish(summary.account, {
          text: requireString(args, "text"), image: image ? localFile(image) : null, video: video ? localFile(video) : null,
          width: Math.max(1, argInt(args, "width") ?? 720), height: Math.max(1, argInt(args, "height") ?? 1280),
          dryRun: argBool(args, "dryRun") === true,
        }));
        return result;
      },
    },
    setVisibility("zuiyou", "zuiyou_set_visibility", "postId"),
    deletePost("zuiyou", "zuiyou_delete_post", "postId"),
  ];
}

export const TOOLS: Tool[] = [
  ...common(), ...xiaohongshu(), ...douyin(), ...xianyuTools(), ...channelsTools(),
  ...weiboTools(), ...toutiaoTools(), toutiaoVideoTool(), ...wechatMpTools(), ...threadsTools(), ...kuaishouTools(), ...bilibiliTools(), ...youtubeTools(), ...xiaomifengTools(), ...zuiyouTools(),
];

export const toolSchema = (tool: Tool) => ({
  name: tool.name, description: tool.description,
  inputSchema: { type: "object", properties: tool.properties, required: tool.required },
});

/** platform 为 null 的公共工具在所有端点都有；平台工具只在 /mcp 和该平台端点 */
export const isVisible = (tool: Tool, endpoint: PlatformId | null) => !tool.platform || !endpoint || tool.platform === endpoint;


/** 评论（抖音、视频号）：读、找没回的、回一条 */
const COMMENTS = { douyin: douyinComments, channels: channelsComments } as const;
type CommentPlatform = keyof typeof COMMENTS;

function commentPlatform(args: Args): CommentPlatform {
  const p = requireString(args, "platform");
  if (p !== "douyin" && p !== "channels") throw new ToolError("platform 只能是 douyin / channels");
  return p;
}

function commentTools(): Tool[] {
  const postParam = strParam("作品 id：抖音是 aweme_id，视频号是 exportId（export/… 开头），来自作品列表或 list_unreplied_comments");
  return [
    {
      name: "list_unreplied_comments",
      description: "抖音和视频号最近几天发的作品里，账号还没回过的一级评论（作者、内容、时间、点赞、IP 属地、所在作品）。"
        + "每天运营看评论用；回复用 reply_comment，带上这里的 platform / accountId / postId / id",
      kind: "read", platform: null,
      properties: { platform: strParam("只看 douyin 或 channels，不填两个都看"), days: intParam("看最近几天发的作品，默认 7，最多 30") },
      required: [],
      run: async (args) => {
        const days = Math.min(30, Math.max(1, argInt(args, "days") ?? 7));
        const only = argString(args, "platform");
        const out: UnrepliedComment[] = [];
        const errors: string[] = [];
        for (const platform of Object.keys(COMMENTS) as CommentPlatform[]) {
          if (only && only !== platform) continue;
          for (const summary of store.summaries().filter((s) => s.account.platform === platform && s.health !== "expired" && s.health !== "banned")) {
            try {
              out.push(...await withAccount(summary, "list_unreplied_comments", () => COMMENTS[platform].listUnreplied(summary.account, days)));
            } catch (error) {
              errors.push(`${platformInfo(platform).label}「${summary.account.nickname}」：${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
        return { comments: out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")), errors };
      },
    },
    {
      name: "list_comments",
      description: "一条抖音或视频号作品的一级评论（最多约 60 条），带 fromMe（账号自己发的）和 repliedByMe（账号回过）",
      kind: "read", platform: null,
      properties: { platform: strParam("douyin 或 channels"), ...accountParam, postId: postParam },
      required: ["platform", "postId"],
      run: async (args, context) => {
        const platform = commentPlatform(args);
        const summary = resolve(args, platform, context);
        return withAccount(summary, "list_comments", () => COMMENTS[platform].listComments(summary.account, requireString(args, "postId")));
      },
    },
    {
      name: "reply_comment",
      description: "以账号身份回复一条视频号的一级评论（公开可见，1–100 字；抖音暂时不能回，只能读）。commentId 是 list_unreplied_comments / list_comments 里的 id。"
        + "回复要中立、贴着评论说，别争论政治、别承诺；同一时间别连着回太多条",
      kind: "write", platform: null,
      properties: { platform: strParam("douyin 或 channels"), ...accountParam, postId: postParam, commentId: strParam("要回复的评论 id"), text: strParam("回复内容") },
      required: ["platform", "postId", "commentId", "text"],
      summary: (args) => `回复评论：${String(args.text ?? "").slice(0, 40)}`,
      run: async (args, context) => {
        const platform = commentPlatform(args);
        // 2026-11-16 试回抖音评论后这个号的登录被踢掉了（接口回「用户未登录」），先不让回，免得再踢
        if (platform === "douyin") throw new ToolError("抖音评论暂时不能自动回复（试的时候登录被踢掉了），只能读；视频号可以回");
        const summary = resolve(args, platform, context);
        return withAccount(summary, "reply_comment", () =>
          COMMENTS[platform].replyComment(summary.account, requireString(args, "postId"), requireString(args, "commentId"), requireString(args, "text")));
      },
    },
  ];
}
