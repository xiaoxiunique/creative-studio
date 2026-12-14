import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ports } from "../../ports";

/// 协议账号（网易小蜜蜂、最右）的登录凭据。这些平台没有可用的网页登录，
/// 登录态只能从手机/现有 SDK 导出成 JSON 后导入；凭据写在用户数据目录，权限 0600，不进数据库、不进 MCP 返回。
/// 数据目录从 SystemPort 取，纯 Node 测试时这个模块也能被加载。
const safeName = (accountId: string) => accountId.replace(/[^A-Za-z0-9._-]/g, "_") + ".json";

function directory(): string {
  const dir = join(ports().system.userDataPath(), "credentials");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function credentialPath(accountId: string): string {
  return join(directory(), safeName(accountId));
}

export function saveCredential(accountId: string, data: unknown): void {
  const file = credentialPath(accountId);
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function loadCredential<T = Record<string, unknown>>(accountId: string): T | null {
  const file = credentialPath(accountId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function removeCredential(accountId: string): void {
  rmSync(credentialPath(accountId), { force: true });
}
