import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import type { Account, PlatformId } from "@shared/types";
import { ports, type Cookie } from "../ports";
import { store } from "./accounts/store";
import { clearPartition, cookies, newPartition, restoreCookies } from "./browser/partition";
import { log } from "./log";
import { check, isSameAccount } from "./platforms/channels/adapter";
import { loadSettings } from "./settings";

/// 两台电脑之间同步登录（走 Tailscale）：家人的视频号在登着她微信的那台电脑上续登录，续完把 Cookie 推到发布用的这台，
/// 这台换进一个新的浏览器环境、认出是这个号才收下。接收方只监听 Tailscale 地址、要令牌；同一个端口也给另一台电脑发 App 更新。
/// 视频号的登录只靠 sessionid、wxuin 两条 Cookie，搬到别的电脑照样能用（2026-11-29 试过）。现在只同步视频号。

export const LINK_PORT = 8793;
const DOMAIN = "weixin.qq.com";

export interface SessionPayload {
  platform: PlatformId | string;
  /** 推送方的账号名：接收方登进去认出的必须是它 */
  nickname: string;
  cookies: Cookie[];
}

/** Tailscale 给的 IPv4（100.64.0.0/10）；没连 Tailscale 就是 null */
export function tailnetAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  for (const list of Object.values(interfaces)) {
    for (const i of list ?? []) {
      if (i.family !== "IPv4" || i.internal) continue;
      const [a, b] = i.address.split(".").map(Number);
      if (a === 100 && b >= 64 && b <= 127) return i.address;
    }
  }
  return null;
}

/** 收下另一台电脑推来的登录：写进新分区，认出是说好的那个号才存成账号（同名视频号覆盖原账号、换到新分区）；不对就丢掉新分区 */
export async function receiveSession(payload: SessionPayload): Promise<Account> {
  if (payload.platform !== "channels") throw new Error("现在只同步视频号的登录");
  const list = (payload.cookies ?? []).filter((c) => (c.domain ?? "").replace(/^\./, "").endsWith(DOMAIN));
  if (!list.some((c) => c.name === "sessionid")) throw new Error("推来的 Cookie 里没有视频号的登录（sessionid）");
  const partition = newPartition();
  ports().partition.prepare(partition);
  await restoreCookies(partition, DOMAIN, list);
  const probe = { id: `link:${partition}`, platform: "channels", uid: "", nickname: payload.nickname, handle: null, avatarUrl: null,
    partition, extra: {}, createdAt: Date.now(), updatedAt: Date.now() } as Account;
  try {
    const state = await check(probe);
    if (state.kind !== "signedIn") throw new Error(state.kind === "signedOut" ? "这份登录在这台电脑上已经失效了" : "视频号后台没加载出来，认不出是哪个号");
    if (!isSameAccount(probe, state.profile)) throw new Error(`同步来的登录是「${state.profile.nickname}」，不是「${payload.nickname}」`);
    ports().page.closeWorker(probe.id);
    const account = await store.saveLogin("channels", { ...state.profile, nickname: payload.nickname }, partition, { fromLink: true });
    store.recordLogin(account, "从另一台电脑同步的登录");
    log.info("Link", `${account.id} 收下另一台电脑同步来的登录`);
    return account;
  } catch (error) {
    ports().page.closeWorker(probe.id);
    await clearPartition(partition).catch(() => {});
    throw error;
  }
}

/** 把一份登录推给另一台电脑，返回对方存成的账号 */
export async function pushSession(to: { target: string; token: string }, payload: SessionPayload): Promise<{ accountId: string; nickname: string }> {
  const r = await fetch(`${to.target.replace(/\/$/, "")}/link/session`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${to.token}` },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(120_000),
  });
  const body = await r.json().catch(() => ({})) as { error?: string; accountId?: string; nickname?: string };
  if (!r.ok) throw new Error(body.error ?? `另一台电脑返回 ${r.status}`);
  return { accountId: body.accountId ?? "", nickname: body.nickname ?? "" };
}

/** 这个账号的登录推给设置里的另一台电脑；没设就什么也不做 */
export async function pushAccount(account: Account): Promise<boolean> {
  const { linkTarget, linkTargetToken } = loadSettings();
  if (!linkTarget || account.platform !== "channels") return false;
  try {
    await pushSession({ target: linkTarget, token: linkTargetToken },
      { platform: account.platform, nickname: account.nickname, cookies: await cookies(account.partition, DOMAIN) });
    log.info("Link", `${account.id} 的登录已同步到另一台电脑`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error("Link", `${account.id} 同步到另一台电脑没成：${message}`);
    if (loadSettings().notifyOnProblem) ports().system.notify(`视频号 · ${account.nickname}`, `登录没同步到另一台电脑：${message}`);
    throw error;
  }
}

/** 登录 / 续登录成功就推（store 发 login 事件）；返回解除的函数 */
export function wireLinkPush(): () => void {
  const onLogin = (account: Account) => void pushAccount(account).catch(() => {});
  store.on("login", onLogin);
  return () => store.off("login", onLogin);
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export interface LinkServer { port: number; close(): void }

/** 接收端：POST /link/session 收登录，GET /link/updates/<文件> 给另一台电脑发 App 更新；都要 Bearer 令牌 */
export function startLinkServer(options: { host: string; port: number; token: string; updatesDir: string }): Promise<LinkServer> {
  const server: Server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    try {
      if (!options.token || req.headers.authorization !== `Bearer ${options.token}`) return reply(401, { error: "令牌不对" });
      const url = new URL(req.url ?? "/", "http://link");
      if (req.method === "POST" && url.pathname === "/link/session") {
        const account = await receiveSession(await readJson(req));
        return reply(200, { accountId: account.id, nickname: account.nickname });
      }
      const file = url.pathname.match(/^\/link\/updates\/([A-Za-z0-9._-]+)$/)?.[1];
      if (req.method === "GET" && file && !file.startsWith(".")) {
        const path = join(options.updatesDir, file);
        if (!existsSync(path)) return reply(404, { error: "没有这个文件" });
        res.writeHead(200, { "content-length": statSync(path).size, "content-type": "application/octet-stream" });
        return void createReadStream(path).pipe(res);
      }
      reply(404, { error: "没有这个接口" });
    } catch (error) {
      reply(400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      const address = server.address();
      resolve({ port: typeof address === "object" && address ? address.port : options.port, close: () => server.close() });
    });
  });
}

/** App 更新包放在这里（发布脚本拷进来），另一台电脑从 /link/updates 取 */
export const updatesDir = () => join(ports().system.userDataPath(), "updates");

let running: LinkServer | null = null;
let retry: ReturnType<typeof setInterval> | null = null;

/** 按设置开 / 关接收端；Tailscale 还没连上就每分钟再试 */
export function applyLink(): void {
  running?.close();
  running = null;
  if (retry) clearInterval(retry);
  retry = null;
  const { linkListen, linkToken } = loadSettings();
  if (!linkListen || !linkToken) return;
  const attempt = async () => {
    const host = tailnetAddress();
    if (!host) return false;
    try {
      running = await startLinkServer({ host, port: LINK_PORT, token: linkToken, updatesDir: updatesDir() });
      log.info("Link", `接收另一台电脑：http://${host}:${LINK_PORT}`);
      return true;
    } catch (error) {
      log.error("Link", `开不了 ${host}:${LINK_PORT}：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };
  void attempt().then((ok) => {
    if (ok) return;
    retry = setInterval(() => void attempt().then((done) => { if (done && retry) { clearInterval(retry); retry = null; } }), 60_000);
  });
}

/** 设置页显示的接收地址 */
export function linkAddress(): string | null {
  const host = tailnetAddress();
  return host ? `http://${host}:${LINK_PORT}` : null;
}
