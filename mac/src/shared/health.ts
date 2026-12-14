// 纯函数：账号状态只由最近的检测结果推出来（不看 Cookie 到期时间，只看有没有失效）。
import { ERROR_ALERT_THRESHOLD, type Health, type SessionCheck } from "./types";

/** checks：最近的检测，新的在前 */
export function deriveHealth(checks: SessionCheck[]): Health {
  return checks[0]?.result ?? "unchecked";
}

/** 最新的几次连续都是 error 的次数 */
export function consecutiveErrors(checks: SessionCheck[]): number {
  let count = 0;
  for (const check of checks) {
    if (check.result !== "error") break;
    count++;
  }
  return count;
}

/** 是否算进「需要处理」：失效 / 需验证 / 封禁，或连续出错到阈值 */
export function needsAttention(health: Health, errors: number): boolean {
  if (health === "expired" || health === "verify" || health === "banned") return true;
  return health === "error" && errors >= ERROR_ALERT_THRESHOLD;
}

/** 「1.2万」这种展示：≥1 万显示万，其它千分位 */
export function formatCount(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return "—";
  if (Math.abs(value) >= 10000) {
    const text = (value / 10000).toFixed(1);
    return (text.endsWith(".0") ? text.slice(0, -2) : text) + "万";
  }
  return Math.trunc(value).toLocaleString("en-US");
}

export function formatSigned(value: number): string {
  return value > 0 ? "+" + formatCount(value) : formatCount(value);
}

export function formatRelative(at: number | null | undefined, now = Date.now()): string {
  if (!at) return "—";
  const seconds = (now - at) / 1000;
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return `${Math.floor(seconds / 86400)} 天前`;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatDateTime(at: number): string {
  const d = new Date(at);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dayString(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
