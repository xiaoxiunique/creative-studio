import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { log } from "./log";
import { electron } from "./shell/electron";

/// 拾帧本机服务：创作、运营和账号桥。Mac 拉起打包在 resources/bin 里的它，
/// 配置目录和令牌跟着服务端（默认 ~/.config/shizhen）。
export const SERVER_PORT = 8821;
export const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;

export function serverConfigDir(): string {
  const override = process.env.SHIZHEN_CONFIG_DIR;
  if (override) return override;
  return join(homedir(), ".config", "shizhen");
}

/** 读取服务端生成的令牌；还没生成或读不到时返回空串 */
export function readServerToken(): string {
  try {
    return readFileSync(join(serverConfigDir(), "token"), "utf8").trim();
  } catch {
    return "";
  }
}

function portOpen(port: number): Promise<boolean> {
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

/** App 启动时拉起后端；端口已有服务就不再拉起。 */
export async function startBackend(): Promise<void> {
  if (await portOpen(SERVER_PORT)) {
    log.info("Backend", `端口 ${SERVER_PORT} 已有服务，不再启动`);
    return;
  }
  const binary = join(electron().app.getAppPath(), "resources", "bin", "shizhen-server");
  if (!existsSync(binary)) {
    log.error("Backend", `找不到后端 ${binary}`);
    return;
  }
  const child = spawn(binary, ["serve", "--port", String(SERVER_PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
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
