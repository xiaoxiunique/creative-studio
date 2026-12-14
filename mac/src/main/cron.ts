/// 定时模式：转发到 CronBox 本机服务（`cronbox serve`，默认 127.0.0.1:4317，本机访问不要令牌）的 /api/invoke/<命令>。
/// 只放看板用得到的几条命令；渲染进程是 file:// 页面，直接请求会被跨域挡掉，所以从主进程走。

const BASE = "http://127.0.0.1:4317/api/invoke/";

export const CRON_COMMANDS = [
  "list_tasks", "list_schedules", "list_jobs_for_script", "list_running_jobs",
  "set_schedule_enabled", "update_schedule", "run_now", "cancel_job", "validate_cron", "upcoming_runs",
] as const;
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
