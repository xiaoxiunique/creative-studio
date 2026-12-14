import { spawn } from "node:child_process";
import { join } from "node:path";
import { ports } from "../../../ports";
import { PlatformError } from "../common";

/// 快手创作者中心 __NS_sig3：md5(compact JSON) 再过一个 JS VM 的 $encode。
/// VM 不能直接搬进 TS，用打包在 resources/kuaishou 的 Node 小工具算；
/// Electron 主进程带 ELECTRON_RUN_AS_NODE=1 启动自己即可当 node 用。

export function sig3(rawBody: string): Promise<string> {
  const script = join(ports().system.appPath(), "resources", "kuaishou", "sig3-cli.cjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 10_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(PlatformError.failed(`快手签名器启动失败：${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(PlatformError.failed(`快手签名器失败：${stderr.trim() || `退出码 ${code}`}`));
      try {
        const result = JSON.parse(stdout) as { ok?: boolean; sig?: string; err?: string };
        if (!result.ok || !result.sig) return reject(PlatformError.failed(`快手签名器返回：${result.err ?? stdout.slice(0, 200)}`));
        resolve(result.sig);
      } catch {
        reject(PlatformError.failed(`快手签名器输出异常：${stdout.slice(0, 200)}`));
      }
    });
    child.stdin.end(rawBody);
  });
}
