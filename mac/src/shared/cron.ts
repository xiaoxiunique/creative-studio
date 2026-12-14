/** 定时模式的纯逻辑：CronBox（本机的定时任务，127.0.0.1:4317）返回的任务 / 计划 / 运行记录怎么排、cron 怎么写成人话。
 *  不碰网络和 React，bun 测试里可直接引入 */

export interface CronTask {
  id: string;
  base_dir: string;
  entry_path: string;
  /** CronBox 里的别名，没起就是文件名 */
  name: string;
  language: string;
  enabled: boolean;
}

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

export interface CronRow {
  schedule: CronSchedule;
  name: string;
  /** 相对脚本目录的路径 */
  script: string;
}

/** 运营的脚本都在 amux 仓库的 hub/scripts 里 */
const OPS_DIR = /\/opc\/hub\/scripts$/;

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

/** 两组：运营在前、其他在后；组里开着的在前，再按名字 */
export function cronBoard(tasks: CronTask[], schedules: CronSchedule[]): { group: "运营" | "其他"; rows: CronRow[] }[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const rows = schedules.map((s): CronRow => {
    const task = byId.get(s.task_id);
    const script = s.script_path.startsWith(s.base_dir + "/") ? s.script_path.slice(s.base_dir.length + 1) : s.script_path;
    return { schedule: s, name: task?.name || script, script };
  });
  const order = (a: CronRow, b: CronRow) => Number(b.schedule.enabled) - Number(a.schedule.enabled) || a.name.localeCompare(b.name, "zh");
  const ops = rows.filter((r) => OPS_DIR.test(r.schedule.base_dir)).sort(order);
  const rest = rows.filter((r) => !OPS_DIR.test(r.schedule.base_dir)).sort(order);
  return [{ group: "运营" as const, rows: ops }, { group: "其他" as const, rows: rest }].filter((g) => g.rows.length > 0);
}

function argsText(json: string): string {
  try {
    const args = JSON.parse(json) as Record<string, unknown>;
    return Object.entries(args).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ");
  } catch {
    return "";
  }
}

/** 列表第二行：什么时候跑，带上参数——同一个脚本的两个计划（发小红书 / 发快手）靠它分清 */
export function scheduleSubtitle(row: CronRow): string {
  const parts = [describeCron(row.schedule.cron_expr), argsText(row.schedule.args)];
  if (!row.schedule.enabled) parts.push("已暂停");
  return parts.filter(Boolean).join(" · ");
}

/** 这个计划自己跑的，加上这个脚本手动跑的（手动跑没有计划 id），新的在前 */
export function jobsOf(jobs: CronJob[], scheduleId: string): CronJob[] {
  return jobs.filter((j) => j.schedule_id === scheduleId || j.schedule_id === null).sort((a, b) => b.created_at.localeCompare(a.created_at));
}
