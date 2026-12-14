import { createRequire } from "node:module";

/// 运行时再取 Electron：纯 Node 测试加载业务模块时不碰 electron。
/// 和 platforms/credentials.ts 的写法一致。
const require = createRequire(import.meta.url);

let cached: typeof import("electron") | null = null;

export function electron(): typeof import("electron") {
  if (!cached) cached = require("electron") as typeof import("electron");
  return cached;
}
