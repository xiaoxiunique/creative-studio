/// 运营的「日常任务」从 CronBox 本机服务（`cronbox serve`，默认 127.0.0.1:4317，本机访问不要令牌）读计划和运行记录：
/// /api/invoke/<命令>。只放只读的几条命令；渲染进程不经主进程调它（运营的读取在主进程 routines.ts 里）。

const BASE = "http://127.0.0.1:4317/api/invoke/";

export const CRON_COMMANDS = ["list_schedules", "list_jobs_for_script"] as const;
export type CronCommand = (typeof CRON_COMMANDS)[number];

export async function cronInvoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (!(CRON_COMMANDS as readonly string[]).includes(command)) throw new Error(`不支持的 CronBox 命令：${command}`);
  let response: Response;
  try {
    response = await fetch(BASE + command, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("连不上 CronBox（127.0.0.1:4317）：打开菜单栏的 CronBox，或者运行 cronbox serve");
  }
  const data = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok || (data && typeof data === "object" && !Array.isArray(data) && data.error)) {
    throw new Error(data?.error ?? `CronBox 返回 HTTP ${response.status}`);
  }
  return data;
}
