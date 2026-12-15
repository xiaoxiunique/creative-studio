import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { log } from "./log";
import { electron } from "./shell/electron";

/// 拍板本机服务：创作、运营和账号桥。Mac 拉起打包在 resources/bin 里的它，
/// 配置目录和令牌跟着服务端（默认 ~/.config/shizhen）。
export const demo = process.env.SHIZHEN_DEMO_PORT !== undefined;
// 开发及演示可以在独立的数据和端口上与正式版并行。
const portOverride = process.env.SHIZHEN_DEMO_PORT ?? process.env.SHIZHEN_SERVER_PORT;
export const isolated = portOverride !== undefined;
export const SERVER_PORT = isolated ? Number(portOverride) : 8821;
if (isolated && (!process.env.SHIZHEN_CONFIG_DIR || !Number.isInteger(SERVER_PORT)
  || SERVER_PORT < 1 || SERVER_PORT > 65535 || SERVER_PORT === 8821)) {
  throw new Error("需要独立的配置目录和服务端口");
}
export const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;

export function serverConfigDir(): string {
  const override = process.env.SHIZHEN_CONFIG_DIR;
  if (override) return override;
  return join(homedir(), ".config", "shizhen");
}

export function serverTokenPath(dir = serverConfigDir()): string {
  return join(dir, "token");
}

/** 生成 48 位十六进制令牌（与 shizhen-server 的 resolve_token 格式一致） */
export function generateServerToken(): string {
  return randomBytes(24).toString("hex");
}

/** 读取服务端生成的令牌；还没生成或读不到时返回空串 */
export function readServerToken(dir = serverConfigDir()): string {
  try {
    return readFileSync(serverTokenPath(dir), "utf8").trim();
  } catch {
    return "";
  }
}

/** 写入服务端令牌（权限 0600，不打日志） */
export function writeServerToken(token: string, dir = serverConfigDir()): void {
  mkdirSync(dir, { recursive: true });
  const path = serverTokenPath(dir);
  writeFileSync(path, token, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** 确保服务端令牌存在：已有就直接读，没有就生成并写入 */
export function ensureServerToken(dir = serverConfigDir()): string {
  const existing = readServerToken(dir);
  if (existing) return existing;
  const token = generateServerToken();
  writeServerToken(token, dir);
  return token;
}

export function isBackendPortOpen(port = SERVER_PORT): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

let backend: ChildProcess | null = null;
let tokenRevision = 0;

export function backendRevision(): number {
  return tokenRevision;
}

/** App 启动时拉起后端；端口已有服务就不再拉起。 */
export async function startBackend(): Promise<void> {
  if (await isBackendPortOpen(SERVER_PORT)) {
    log.info("Backend", `端口 ${SERVER_PORT} 已有服务，不再启动`);
    return;
  }
  const binary = join(electron().app.getAppPath(), "resources", "bin", "shizhen-server");
  if (!existsSync(binary)) {
    log.error("Backend", `找不到后端 ${binary}`);
    return;
  }
  // 先确保令牌文件存在，避免前端首次读配对码时和 shizhen-server 首启写文件撞车
  ensureServerToken();
  const args = ["serve", "--port", String(SERVER_PORT)];
  if (isolated) args.push("--host", "127.0.0.1");
  const child = spawn(binary, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SHIZHEN_USER_DATA: electron().app.getPath("userData") },
  });
  backend = child;
  child.stdout?.on("data", (chunk: Buffer) => {
    const line = chunk.toString().trim();
    if (line && !line.includes("Token auth")) log.info("Backend", line);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString().trim();
    if (line && !line.includes("Token auth")) log.error("Backend", line);
  });
  child.once("error", (error) => {
    log.error("Backend", `启动失败：${error.message}`);
    if (backend === child) backend = null;
  });
  child.once("exit", (code, signal) => {
    if (backend === child) backend = null;
    if (!code && !signal) log.info("Backend", "后端已退出");
    else log.error("Backend", `后端退出（${signal ?? code}）`);
  });
  log.info("Backend", `已启动 pid ${child.pid ?? "?"}`);
}

/** App 退出时一并停掉自己拉起的后端。 */
export function stopBackend(): void {
  const child = backend;
  backend = null;
  if (!child || child.exitCode !== null || child.killed) return;
  child.kill("SIGTERM");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPort(wantOpen: boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await isBackendPortOpen(SERVER_PORT)) === wantOpen) return true;
    await sleep(100);
  }
  return (await isBackendPortOpen(SERVER_PORT)) === wantOpen;
}

/** 停掉自己拉起的后端并等进程退出、端口释放；不是本进程拉起的返回 false */
async function stopOwnedBackend(timeoutMs = 3000): Promise<boolean> {
  const child = backend;
  backend = null;
  if (!child || child.exitCode !== null || child.killed) return false;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      finish();
    }, timeoutMs);
    child.once("exit", finish);
    child.kill("SIGTERM");
  });
  await waitForPort(false, 2000);
  return true;
}

/**
 * 重新生成服务端令牌，并重启本 App 拉起的 shizhen-server 让旧令牌立即失效。
 * 如果 8821 是由外部进程启动的，则只更新令牌文件，不杀外部进程。
 */
export async function regenerateServerToken(): Promise<{ token: string; restarted: boolean; externalRunning: boolean }> {
  const token = generateServerToken();
  writeServerToken(token);
  tokenRevision += 1;
  log.info("Backend", "已重新生成拍板服务令牌");

  const hadOwned = await stopOwnedBackend();
  if (hadOwned) {
    await startBackend();
    await waitForPort(true, 3000);
    return { token, restarted: true, externalRunning: false };
  }

  if (await isBackendPortOpen(SERVER_PORT)) {
    return { token, restarted: false, externalRunning: true };
  }

  await startBackend();
  const opened = await waitForPort(true, 2000);
  return { token, restarted: opened, externalRunning: false };
}
