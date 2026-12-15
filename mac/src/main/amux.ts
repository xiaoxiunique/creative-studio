import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { uploadType } from "@shared/uploads";
import { electron } from "./shell/electron";
import { loadSettings } from "./settings";
import { demo, readServerToken, SERVER_URL } from "./backend";

/** 拼 amux 的 HTTP 地址；path 以 `/` 开头，有令牌时放进 query */
export function amuxHttpUrl(base: string, path: string, token: string): string {
  const url = base.replace(/\/+$/, "") + path;
  if (!token) return url;
  return url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token);
}

/** 拼 amux 的 WebSocket 地址：http→ws、https→wss */
export function amuxWsUrl(base: string, path: string, query: Record<string, string>, token: string): string {
  const params = new URLSearchParams(query);
  if (token) params.set("token", token);
  const search = params.toString();
  return base.replace(/\/+$/, "").replace(/^http/, "ws") + path + (search ? "?" + search : "");
}

/** 按扩展名定上传的 Content-Type（只认 amux 收的类型） */
export function contentTypeFor(file: string): string {
  return uploadType(file)?.contentType ?? "application/octet-stream";
}

/** 渲染进程给的请求路径必须以 `/` 开头：`@host/…` 之类拼到地址后面会换主机，令牌就发到别处了 */
export function isAmuxPath(path: string): boolean {
  return typeof path === "string" && path.startsWith("/");
}

/** 原样转发每块，每块之后回调累计字节数（上传进度用，不整个读进内存） */
export async function* countingStream(source: AsyncIterable<Uint8Array>, onSent: (sent: number) => void): AsyncIterable<Uint8Array> {
  let sent = 0;
  for await (const chunk of source) {
    yield chunk;
    sent += chunk.length;
    onSent(sent);
  }
}

/** 「测试连接」用设置页里填着的地址和令牌（还没应用，不读也不存设置）；地址不是 http(s) 的完整地址返回 null */
export function testTarget(base: string, token: string): { base: string; token: string } | null {
  if (typeof base !== "string") return null;
  const value = base.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]/i.test(value)) return null;
  try {
    new URL(value);
  } catch {
    return null;
  }
  return { base: value, token: typeof token === "string" ? token.trim() : "" };
}

function config() {
  if (demo) return { base: SERVER_URL, token: readServerToken() };
  const { amuxUrl, amuxToken } = loadSettings();
  const base = amuxUrl.replace(/\/+$/, "");
  // 连本机拍板后端且没单独填令牌时，用服务端配置目录里的令牌
  const token = amuxToken || (base === SERVER_URL ? readServerToken() : "");
  return { base, token };
}

function headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

/** 响应先按 JSON 解析，不是 JSON 就原样给文本 */
async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorOf(data: unknown, status: number): string {
  const message = (data as { error?: unknown } | null)?.error;
  return typeof message === "string" && message ? message : `amux 返回 ${status}`;
}

function networkError(base: string, e: unknown): string {
  return `连不上 amux（${base}）：${e instanceof Error ? e.message : String(e)}`;
}

/** 主进程里调 amux 的接口（地址、令牌按设置）；渲染进程经 amux:request 也走这里 */
export async function amuxRequest(method: string, path: string, body?: unknown, target = config()) {
  const { base, token } = target;
  if (!isAmuxPath(path)) return { ok: false, status: 0, data: null, error: `请求路径不对：${String(path)}` };
  try {
    const res = await fetch(amuxHttpUrl(base, path, token), {
      method,
      headers: headers(token, body === undefined ? {} : { "content-type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await readBody(res);
    return res.ok ? { ok: true, status: res.status, data } : { ok: false, status: res.status, data, error: errorOf(data, res.status) };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: networkError(base, e) };
  }
}

async function upload(localPath: string, progress: (sent: number, total: number) => void) {
  const { base, token } = config();
  if (!uploadType(localPath)) return { ok: false, error: "只能上传 jpg / png 图片或 mov / mp4 / m4v 视频" };
  try {
    const { size: total } = await stat(localPath);
    const stream = Readable.from(countingStream(createReadStream(localPath), (sent) => progress(sent, total)));
    const res = await fetch(amuxHttpUrl(base, "/api/creation/uploads", token), {
      method: "POST",
      headers: headers(token, { "content-type": contentTypeFor(localPath) }),
      body: Readable.toWeb(stream) as unknown as BodyInit,
      duplex: "half",
    } as RequestInit);
    const data = await readBody(res);
    if (!res.ok) return { ok: false, error: errorOf(data, res.status) };
    return { ok: true, path: (data as { path?: string }).path };
  } catch (e) {
    return { ok: false, error: networkError(base, e) };
  }
}

/** 注册 `amux:*` IPC；渲染进程从 file:// 加载、amux 不发 CORS 头，所以 HTTP 和上传都经主进程转发 */
export function registerAmuxIpc() {
  const { ipcMain, session } = electron();
  // 例外是创作的成片：舞台「引用此刻」要在画布上读视频像素，跨域又没有 CORS 头时画布读不出来，
  // 所以给主窗口（默认会话）收到的创作媒体补一个；各账号的浏览器分区不受影响
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["http://*/api/creation/media/*", "https://*/api/creation/media/*"] },
    ({ responseHeaders }, done) => done({ responseHeaders: { ...responseHeaders, "Access-Control-Allow-Origin": ["*"] } }),
  );
  ipcMain.handle("amux:config", () => {
    const { base, token } = config();
    const httpBase = base.replace(/\/+$/, "");
    return { httpBase, wsBase: httpBase.replace(/^http/, "ws"), token };
  });
  ipcMain.handle("amux:request", (_event, method: string, path: string, body?: unknown) => amuxRequest(method, path, body));
  if (demo) {
    ipcMain.handle("amux:upload", () => ({ ok: false, error: "演示环境不执行" }));
    return;
  }
  ipcMain.handle("library:status", async () => {
    // 远程后端的目录不在这台 Mac 上，不能用本机的目录选择框配置。
    if (config().base !== SERVER_URL) return null;
    return amuxRequest("GET", "/api/setup");
  });
  ipcMain.handle("amux:test", (_event, base: string, token: string) => {
    const target = testTarget(base, token);
    if (!target) return { ok: false, status: 0, data: null, error: "地址要以 http:// 或 https:// 开头" };
    if (!target.token && target.base === SERVER_URL) target.token = readServerToken();
    return amuxRequest("GET", "/api/creation/projects", undefined, target);
  });
  ipcMain.handle("amux:upload", (event, id: string, localPath: string) =>
    upload(localPath, (sent, total) => {
      if (!event.sender.isDestroyed()) event.sender.send("amux:uploadProgress", { id, sent, total });
    }));
}
