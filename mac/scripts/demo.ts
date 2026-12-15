import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyDemo } from "./demo-data";

const app = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "shizhen-demo-"));
const config = join(dir, "config");
const userData = join(dir, "userData");
const env = { HOME: dir, SHIZHEN_CONFIG_DIR: config, TZ: process.env.TZ };
let server: Bun.Subprocess<"ignore", "pipe", "inherit"> | undefined;
let desktop: Bun.Subprocess | undefined;

function stop() {
  if (desktop?.exitCode === null) desktop.kill();
  if (server?.exitCode === null) server.kill();
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);

try {
  copyDemo(resolve(app, "../demo"), config);
  mkdirSync(userData);
  // 端口由系统分配，只接受这个子进程确认以只读模式启动的地址。
  const binary = resolve(app, "../server/target/debug/shizhen-server");
  server = Bun.spawn([binary, "serve", "--host", "127.0.0.1", "--port", "0"], {
    cwd: config, env: { ...env, PATH: "" }, stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const reader = server.stdout.getReader();
  const decoder = new TextDecoder();
  let line = "";
  while (!line.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    line += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  const port = /^shizhen-server demo listening on http:\/\/127\.0\.0\.1:(\d+)$/m.exec(line)?.[1];
  if (!port || Number(port) === 8821) throw new Error("未能启动独立的只读演示服务");
  console.log(`拍板演示服务已启动（端口 ${port}）。关闭演示窗口即可退出。`);
  desktop = Bun.spawn([require("electron"), ".", `--user-data-dir=${userData}`], {
    cwd: app, stdout: "inherit", stderr: "inherit",
    env: { ...process.env, ...env, SHIZHEN_DEMO_PORT: port, ELECTRON_RENDERER_URL: undefined, TMPDIR: dir },
  });
  await Promise.race([desktop.exited, server.exited]);
  if (desktop.exitCode !== 0) process.exitCode = 1;
} finally {
  stop();
  await Promise.all([desktop?.exited, server?.exited]);
  rmSync(dir, { recursive: true, force: true });
}
