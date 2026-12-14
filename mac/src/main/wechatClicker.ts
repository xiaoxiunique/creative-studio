import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ports } from "../ports";

/// 自动点微信「<应用名> 申请使用」授权窗的助手（native/wechat-auth-clicker.swift）。每行输出一条状态；没编出来时返回 null。
/// 应用名是微信登录页上写的那个：视频号是「视频号创作平台」，快手是「快手」。

export function startAuthClicker(onStatus: (line: string) => void, app = "视频号创作平台"): ChildProcess | null {
  const binary = join(ports().system.appPath(), "resources", "bin", "wechat-auth-clicker");
  if (!existsSync(binary)) {
    onStatus("没有自动确认助手（bun run build:native），请在微信中手动点允许");
    return null;
  }
  const child = spawn(binary, [app], { stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const line = chunk.trim().split("\n").pop();
    if (line) onStatus(line);
  });
  return child;
}
