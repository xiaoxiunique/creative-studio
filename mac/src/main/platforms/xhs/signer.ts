import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "../../log";
import { ports, type PageHandle } from "../../../ports";
import { PlatformError, sleep } from "../common";

/// 小红书请求签名器（对照 Swift XhsSigner）。x-s 由站点自己的 mnsv2 算，没法离线复刻：
/// 常驻一个隐藏页加载 explore（不带账号，独立的内存分区），页面脚本之前注入 crypto-js + sign.js（暴露 signv2 / xhsCommon），
/// 每个请求实时签。未登录页面会弹登录框、轮询二维码：注入 login-guard.js 拦掉。
/// 签名材料 = 逐字节的 path+query + 逐字节的 body，和真正发出的请求一致，否则 406。

export interface SignProfile {
  s0: number;
  appVersion: string;
  deviceType: string;
  platform: string;
  buildVersion: string;
}

/** edith 读接口用 standard，creator 写接口用 creator；deviceType 必须与同请求另一个头一致，否则 461 */
export const STANDARD: SignProfile = { s0: 1, appVersion: "4.4.3", deviceType: "iOS", platform: "xhs-pc-web", buildVersion: "6.52.7" };
export const CREATOR: SignProfile = { s0: 3, appVersion: "4.3.3", deviceType: "Mac OS", platform: "ugc", buildVersion: "1.3.0" };

const PARTITION = "xhs-signer";
const resource = (name: string) => readFileSync(join(ports().system.appPath(), "resources", "xhs", name), "utf8");

let page: PageHandle | null = null;
let ready = false;
let loading: Promise<void> | null = null;

async function createWindow(): Promise<PageHandle> {
  const next = ports().page.hidden(PARTITION, "shizhen-xhs-signer");
  // 先有个文档再挂调试会话：全新页面上 Page.enable 会一直等
  await ports().page.load(next, "about:blank");
  ports().page.attachDebugger(next, "1.3");
  await ports().page.sendDebuggerCommand(next, "Page.enable");
  // 注入顺序：登录守卫 → crypto-js → 把 md5 挂到 window.md5（sign.js 用 window.md5）→ sign.js
  const scripts = [
    resource("login-guard.js"),
    resource("crypto-js.js"),
    "(function(){try{if(typeof CryptoJS!=='undefined'&&CryptoJS.MD5){window.md5=function(m){return CryptoJS.MD5(m).toString();};}}catch(e){}})();",
    resource("sign.js"),
  ];
  for (const source of scripts) await ports().page.sendDebuggerCommand(next, "Page.addScriptToEvaluateOnNewDocument", { source });
  ports().page.onPage(next, "render-process-gone", () => {
    ready = false;
  });
  return next;
}

const js = <T = unknown>(expression: string) => ports().page.evaluateExpression<T>(page!, expression);

async function hasSignv2(): Promise<boolean> {
  try {
    return await js<boolean>(`(function(){ if(!window.mnsv2&&window._webmsxyw){window.mnsv2=window._webmsxyw;}
      return typeof window.signv2==='function' && typeof window.xhsCommon==='function' && typeof window.md5==='function'
        && (typeof window.mnsv2==='function'||typeof window._webmsxyw==='function'); })()`);
  } catch {
    return false;
  }
}

/** b1 是设备指纹，异步算好后写进 localStorage；太短说明还没算全 */
async function fingerprintReady(): Promise<boolean> {
  try {
    return await js<boolean>("((window.localStorage && localStorage.getItem('b1')) || '').length > 10");
  } catch {
    return false;
  }
}

async function isBlank(): Promise<boolean> {
  try {
    return await js<boolean>("(document.documentElement ? document.documentElement.outerHTML.length : 0) < 1000 && typeof window._webmsxyw !== 'function'");
  } catch {
    return false;
  }
}

async function loadOnce(): Promise<void> {
  if (!page || ports().page.isDestroyed(page)) page = await createWindow();
  ready = false;
  await ports().page.load(page, "https://www.xiaohongshu.com/explore", 25_000);
  for (let tick = 0; tick < 40; tick++) {
    if ((await hasSignv2()) && (await fingerprintReady())) {
      ready = true;
      return;
    }
    // 3 秒后仍是空文档、站点脚本没跑起来，不必再等满 20 秒
    if (tick === 6 && (await isBlank())) break;
    await sleep(500);
  }
  throw PlatformError.failed("小红书签名器未就绪，请稍后重试");
}

export async function ensureReady(): Promise<void> {
  if (ready && page && !ports().page.isDestroyed(page) && (await hasSignv2())) return;
  if (!loading) {
    loading = (async () => {
      try {
        await loadOnce();
      } catch {
        // 冷启动偶发空白 explore：换一个全新的页面再试，最多两次
        for (let attempt = 1; attempt <= 2; attempt++) {
          log.error("XhsSigner", `签名页未就绪，换新页面重试 ${attempt}`);
          if (page && !ports().page.isDestroyed(page)) ports().page.destroy(page);
          page = null;
          await sleep(attempt * 1000);
          try {
            await loadOnce();
            return;
          } catch (error) {
            if (attempt === 2) throw error;
          }
        }
      }
    })().finally(() => {
      loading = null;
    });
  }
  await loading;
}

async function evalString(expression: string): Promise<string> {
  const value = await js(`(function(){ try { return ${expression}; } catch(e){ return '__ERR__'+e.message; } })()`);
  if (typeof value !== "string") throw PlatformError.failed("小红书签名失败：返回非字符串");
  if (value.startsWith("__ERR__")) throw PlatformError.failed("小红书签名失败：" + value.slice(7));
  return value;
}

/** 一次请求要用的全部签名头。bodyString 为签名材料里的 body（GET 传空） */
export async function signHeaders(apiPath: string, bodyString: string, a1: string, profile: SignProfile): Promise<Record<string, string>> {
  await ensureReady();
  const config = JSON.stringify({ appVersion: profile.appVersion, platform: profile.platform, deviceType: profile.deviceType });
  const xs = await evalString(`window.signv2(${JSON.stringify(apiPath)}, ${JSON.stringify(bodyString)}, ${config})`);
  // 现网桌面端 x-s-common 的 b1(x8)=null，不传 b1；仍需 b1b1 / dsllt / dsl
  const context = `{ b1: '', b1b1: (window.localStorage && localStorage.getItem('b1b1')) || '1',
    dsllt: (window.localStorage && localStorage.getItem('dsllt')) || '',
    dsl: typeof window._dsl !== 'undefined' ? String(window._dsl) : '' }`;
  const commonConfig = JSON.stringify({
    s0: profile.s0, appVersion: profile.appVersion, deviceType: profile.deviceType,
    platform: profile.platform, buildVersion: profile.buildVersion, x6: "", x7: "",
  });
  const common = await evalString(`window.xhsCommon(${JSON.stringify(a1)}, ${context}, ${commonConfig})`);
  return {
    "x-s": xs,
    "x-t": String(Date.now()),
    "x-s-common": common,
    "x-b3-traceid": randomBytes(8).toString("hex"),
    "x-xray-traceid": xrayTraceId(),
  };
}

/** 发布笔记的请求体：sign.js buildCreateNotePayload。签名材料与实发 body 必须是这同一个字符串 */
export async function createNotePayload(noteData: Record<string, unknown>): Promise<string> {
  await ensureReady();
  return evalString(`window.buildCreateNotePayload(${JSON.stringify(noteData)})`);
}

function xrayTraceId(): string {
  const prefix = ((BigInt(Date.now()) << 12n) | BigInt(Math.floor(Math.random() * 4096))).toString(16);
  return prefix + randomBytes(8).toString("hex");
}

export function signerDiagnostics(): Promise<unknown> {
  if (!page || ports().page.isDestroyed(page)) return Promise.resolve({ ready: false });
  return js(`({ ready: ${ready}, b1: ((localStorage.getItem('b1'))||'').length, mnsv2: typeof window.mnsv2,
    webmsxyw: typeof window._webmsxyw, href: location.href.slice(0,80) })`);
}
