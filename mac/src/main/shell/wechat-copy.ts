/// 微信副本的系统那一半：跑 ditto / codesign / hdiutil、下载安装包、看副本装没装、开没开。做副本在后台跑，设置页轮询进度。
import { execFile } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ports } from "../../ports";
import { log } from "../log";
import { buildCopy, COPY_NUMBERS, copyApp, type CopyRunner } from "../wechatCopy";
import { QUICK_LOGIN_PORTS, wechatOnPort } from "../wechatPorts";

export interface WechatCopy {
  n: number;
  installed: boolean;
  version: string | null;
  running: boolean;
}

export interface WechatCopyStatus {
  /** 每个副本位置（WeChat2、WeChat3）现在怎样 */
  copies: WechatCopy[];
  /** 正在做哪个副本、进度；没在做 null */
  building: { n: number; text: string } | null;
  /** 上次做副本失败的原因 */
  error: string | null;
  /** 电脑上开着并已登录的微信（原来的和副本），按网页快捷登录找的顺序 */
  wechats: Array<{ port: number; wechat: string }>;
}

const run = (cmd: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
    (error ? reject(new Error(`${cmd.split("/").pop()}：${String(stderr).trim() || error.message}`)) : resolve(stdout)));
});

const runner: CopyRunner = {
  run,
  async download(url, to, onProgress) {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`下载安装包失败：HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 0;
    let got = 0;
    let shown = -1;
    const body = Readable.fromWeb(res.body as never);
    body.on("data", (chunk: Buffer) => {
      got += chunk.length;
      const percent = total ? Math.floor((got / total) * 100) : 0;
      if (percent !== shown) { shown = percent; onProgress?.(percent); }
    });
    await pipeline(body, createWriteStream(to));
  },
  remove: (path) => rm(path, { recursive: true, force: true }),
};

let building: WechatCopyStatus["building"] = null;
let lastError: string | null = null;

export async function wechatCopyStatus(): Promise<WechatCopyStatus> {
  const copies = await Promise.all(COPY_NUMBERS.map(async (n): Promise<WechatCopy> => {
    const app = copyApp(n);
    const installed = existsSync(app);
    const version = installed
      ? (await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", `${app}/Contents/Info.plist`]).catch(() => "")).trim() || null
      : null;
    const running = installed && Boolean((await run("/usr/bin/pgrep", ["-f", `${app}/Contents/MacOS/WeChat$`]).catch(() => "")).trim());
    return { n, installed, version, running };
  }));
  const found = await Promise.all(QUICK_LOGIN_PORTS.map(async (port) => ({ port, wechat: await wechatOnPort(port) })));
  return { copies, building, error: lastError, wechats: found.filter((w): w is { port: number; wechat: string } => Boolean(w.wechat)) };
}

/** 后台做第 n 个副本（已有就用官网最新版重做）；正在做别的时什么也不干 */
export function startWechatCopy(n: number): void {
  if (building || !COPY_NUMBERS.includes(n)) return;
  building = { n, text: "开始" };
  lastError = null;
  const dmg = join(ports().system.userDataPath(), "WeChatMac.dmg");
  const entitlements = join(ports().system.appPath(), "resources", "wechat-copy.entitlements");
  void buildCopy(runner, n, dmg, entitlements, (text) => { building = { n, text }; })
    .then(() => log.info("WechatCopy", `副本做好了：${copyApp(n)}`))
    .catch((error) => {
      lastError = error instanceof Error ? error.message : String(error);
      log.error("WechatCopy", `副本没做成：${lastError}`);
    })
    .finally(() => { building = null; });
}

export async function openWechatCopy(n: number): Promise<void> {
  if (!COPY_NUMBERS.includes(n) || !existsSync(copyApp(n))) throw new Error("还没有这个微信副本，先做一个");
  await run("/usr/bin/open", ["-n", copyApp(n)]);
}
