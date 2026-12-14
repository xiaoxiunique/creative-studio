/** 运营日常任务用到的 CronBox（本机的定时任务，127.0.0.1:4317）计划 / 运行记录类型，以及 cron 怎么写成人话。
 *  不碰网络和 React，bun 测试里可直接引入 */

export interface CronSchedule {
  id: string;
  task_id: string;
  script_path: string;
  base_dir: string;
  cron_expr: string;
  timezone: string;
  /** JSON 字符串 */
  args: string;
  enabled: boolean;
  one_shot: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
}

export interface CronJob {
  id: string;
  schedule_id: string | null;
  status: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  exit_code: number | null;
  error: string | null;
  logs: string;
  args: string;
}

/** 运营的脚本都在 amux 仓库的 hub/scripts 里 */
const pad = (n: string) => n.padStart(2, "0");
const times = (minute: string, hours: string) => hours.split(",").map((h) => `${pad(h)}:${pad(minute)}`).join("、");

export function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [minute, hour, day, month, week] = f;
  const plain = (s: string) => /^\d+$/.test(s);
  if (day !== "*" || month !== "*") return expr;
  if (minute.startsWith("*/") && hour === "*" && week === "*") return `每 ${minute.slice(2)} 分钟`;
  if (!plain(minute)) return expr;
  if (hour === "*" && week === "*") return minute === "0" ? "每小时整点" : `每小时第 ${minute} 分`;
  if (hour.startsWith("*/") && week === "*") return `每 ${hour.slice(2)} 小时` + (minute === "0" ? "" : `（第 ${minute} 分）`);
  if (!hour.split(",").every(plain)) return expr;
  if (week === "*") return `每天 ${times(minute, hour)}`;
  if (week === "1-5") return `工作日 ${times(minute, hour)}`;
  if (week === "0,6" || week === "6,0") return `周末 ${times(minute, hour)}`;
  return expr;
}
