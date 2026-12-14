#!/usr/bin/env bun
/**
 * 探测闲鱼登录态还能撑多久。
 *
 * 每 10 分钟由 CronBox 调一次：通过薯薯桌面版的 MCP 触发一次真实检测，
 * 把结果写进 scripts/.state/xianyu-login-expiry.json。
 *
 * - 第一次正常：记下 firstOkAt，开始计时
 * - 变成 expired / banned：输出从 firstOkAt 到现在的持续时间，并以退出码 1 让 CronBox 通知一次
 * - 重新登录恢复：重新开始计时
 * - App / MCP 没开：只打印跳过，不把账号误判成过期
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DB_PATH = join(homedir(), "Library/Application Support/shushu-desktop/shushu.sqlite");
const STATE_DIR = join(import.meta.dir, ".state");
const STATE_PATH = join(STATE_DIR, "xianyu-login-expiry.json");

type AccountStatus = {
  accountId: string;
  nickname: string;
  status: string;
  statusLabel: string;
  lastCheckDetail: string | null;
};

type ProbeState = {
  firstOkAt: number | null;
  lastOkAt: number | null;
  expiredAt: number | null;
  lastStatus: string;
  lastDetail: string | null;
};

type StateFile = Record<string, ProbeState>;

type McpConfig = { port: number; requiresToken: boolean; token: string };

function readConfig(): McpConfig {
  if (!existsSync(DB_PATH)) throw new Error(`找不到数据库：${DB_PATH}`);
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const row = db.query("SELECT value FROM kv WHERE key = ?").get("mcp_config") as { value: string } | null;
    if (!row) throw new Error("数据库里没有 mcp_config，先打开一次薯薯桌面版");
    const config = JSON.parse(row.value) as Partial<McpConfig>;
    if (!config.port) throw new Error("mcp_config 里没有端口");
    return { port: config.port, requiresToken: config.requiresToken !== false, token: String(config.token ?? "") };
  } finally {
    db.close();
  }
}

async function callTool(config: McpConfig, name: string, args: Record<string, unknown>): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "cronbox-xianyu-expiry" };
  if (config.requiresToken) headers.Authorization = `Bearer ${config.token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(`http://127.0.0.1:${config.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
    const message = await response.json() as any;
    if (message.error) throw new Error(`MCP 错误：${message.error.message}`);
    const result = message.result;
    const text = result?.content?.find((item: any) => item.type === "text")?.text;
    if (result?.isError) throw new Error(text || `${name} 失败`);
    if (typeof text !== "string") throw new Error(`${name} 没有返回文本`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function readState(): StateFile {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as StateFile;
  } catch {
    return {};
  }
}

function writeState(state: StateFile): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n");
}

function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const mins = minutes % 60;
  const parts = [];
  if (days) parts.push(`${days}天`);
  if (hours) parts.push(`${hours}小时`);
  parts.push(`${mins}分钟`);
  return parts.join(" ");
}

function iso(at: number | null): string {
  return at ? new Date(at).toISOString() : "—";
}

async function main(): Promise<number> {
  const stamp = new Date().toISOString();
  let config: McpConfig;
  try {
    config = readConfig();
  } catch (error) {
    console.error(`[${stamp}] 配置读取失败：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  let accounts: AccountStatus[];
  try {
    accounts = await callTool(config, "check_session", { platform: "xianyu" }) as AccountStatus[];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ECONNREFUSED|fetch failed|Unable to connect|aborted/i.test(message)) {
      console.log(`[${stamp}] 薯薯桌面版 / MCP 没在跑，跳过这次探测（${message}）`);
      return 0;
    }
    console.error(`[${stamp}] 探测失败：${message}`);
    return 1;
  }

  if (!Array.isArray(accounts) || accounts.length === 0) {
    console.log(`[${stamp}] 没有闲鱼账号，跳过`);
    return 0;
  }

  const state = readState();
  let exitCode = 0;
  for (const account of accounts) {
    const previous = state[account.accountId] ?? {
      firstOkAt: null, lastOkAt: null, expiredAt: null, lastStatus: "", lastDetail: null,
    };
    const now = Date.now();
    const expired = account.status === "expired" || account.status === "banned";
    const ok = account.status === "ok";

    if (expired) {
      const firstExpired = previous.expiredAt === null;
      if (firstExpired) previous.expiredAt = now;
      const duration = previous.firstOkAt ? formatDuration(now - previous.firstOkAt) : "未知（第一次探测就已经失效）";
      console.log(
        `[${stamp}] ${account.accountId}「${account.nickname}」${firstExpired ? "刚刚失效" : "仍然失效"}：` +
        `${account.statusLabel}${account.lastCheckDetail ? ` · ${account.lastCheckDetail}` : ""}；` +
        `从 ${iso(previous.firstOkAt)} 起共 ${duration}`,
      );
      if (firstExpired) exitCode = 1;
    } else if (ok) {
      if (previous.expiredAt !== null) {
        console.log(`[${stamp}] ${account.accountId}「${account.nickname}」已恢复，重新开始计时`);
        previous.firstOkAt = now;
        previous.expiredAt = null;
      } else if (previous.firstOkAt === null) {
        console.log(`[${stamp}] ${account.accountId}「${account.nickname}」正常，开始计时：${iso(now)}`);
        previous.firstOkAt = now;
      }
      previous.lastOkAt = now;
      const duration = previous.firstOkAt ? formatDuration(now - previous.firstOkAt) : "0分钟";
      console.log(`[${stamp}] ${account.accountId}「${account.nickname}」正常，已连续 ${duration}`);
    } else {
      console.log(
        `[${stamp}] ${account.accountId}「${account.nickname}」需要留意：${account.statusLabel}` +
        `${account.lastCheckDetail ? ` · ${account.lastCheckDetail}` : ""}（还没算过期）`,
      );
    }

    previous.lastStatus = account.status;
    previous.lastDetail = account.lastCheckDetail;
    state[account.accountId] = previous;
  }

  writeState(state);
  return exitCode;
}

process.exit(await main());
