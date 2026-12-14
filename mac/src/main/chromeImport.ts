/**
 * 「从 Chrome 导入」：在开着调试端口的 Chrome（devchrome 起的那种）里登录好平台，这边经 CDP 读出它的 Cookie，
 * 交给「粘贴 Cookie」那条导入。不用装扩展、不用手动导出；Google 这种不让内嵌浏览器登录的平台尤其省事。
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cdpCookiesToExport, runningChromes, type DebugChrome } from "./chromeImportParse";

const run = promisify(execFile);

async function reachable(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** 正在运行的调试 Chrome：devchrome 列出来的；没有 devchrome 就看 9222 上有没有 */
export async function listDebugChromes(): Promise<DebugChrome[]> {
  for (const bin of [join(homedir(), ".local/bin/devchrome"), "devchrome"]) {
    try {
      const { stdout } = await run(bin, ["list", "--json"], { timeout: 5000 });
      return runningChromes(JSON.parse(stdout));
    } catch {
      // 换下一个；都没有就探 9222
    }
  }
  return (await reachable(9222)) ? [{ name: "调试 Chrome", port: 9222 }] : [];
}

/** 那个 Chrome 里的全部 Cookie（浏览器级 `Storage.getCookies`），转成扩展导出的 JSON 格式 */
export async function chromeCookies(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`连不上 127.0.0.1:${port} 的 Chrome`);
  const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!webSocketDebuggerUrl) throw new Error(`127.0.0.1:${port} 不是 Chrome 的调试端口`);
  const cookies = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const ws = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error("读 Cookie 超时")); }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Storage.getCookies" }));
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`连不上 127.0.0.1:${port} 的 Chrome`)); };
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: { cookies?: Record<string, unknown>[] }; error?: { message?: string } };
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message ?? "读 Cookie 失败"));
      else resolve(msg.result?.cookies ?? []);
    };
  });
  return JSON.stringify(cdpCookiesToExport(cookies));
}
