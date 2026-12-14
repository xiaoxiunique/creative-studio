import { expect, test } from "bun:test";
import { cronBoard, describeCron, jobsOf, scheduleSubtitle, type CronJob, type CronSchedule, type CronTask } from "../src/shared/cron";

const OPS = "/Users/not/projects/devs/opensource/xiaoxiunique/opc/hub/scripts";
const task = (id: string, base_dir: string, entry_path: string, name: string): CronTask => ({ id, base_dir, entry_path, name, language: "bun", enabled: true });
const schedule = (id: string, task_id: string, path: string, cron_expr: string, extra: Partial<CronSchedule> = {}): CronSchedule => ({
  id, task_id, script_path: path, base_dir: path.slice(0, path.lastIndexOf("/")), cron_expr, timezone: "Asia/Shanghai", args: "{}",
  enabled: true, one_shot: false, next_run_at: null, last_run_at: null, ...extra,
});

test("常见的 cron 写成人话，认不出来的原样给", () => {
  expect(describeCron("0 13 * * *")).toBe("每天 13:00");
  expect(describeCron("0 9,12,15 * * *")).toBe("每天 09:00、12:00、15:00");
  expect(describeCron("0 * * * *")).toBe("每小时整点");
  expect(describeCron("5 */6 * * *")).toBe("每 6 小时（第 5 分）");
  expect(describeCron("*/10 * * * *")).toBe("每 10 分钟");
  expect(describeCron("30 8 * * 1-5")).toBe("工作日 08:30");
  expect(describeCron("0 9 1 * *")).toBe("0 9 1 * *");
});

test("看板：运营脚本（opc/hub/scripts）排前面，同一个脚本的两个计划各占一行，名字用 CronBox 里的别名", () => {
  const tasks = [task("t1", OPS, "xhs-backfill.mjs", "全占说旧视频每天补发 5 条到小红书"), task("t2", "/x/scripts", "a.sh", "别的任务"), task("t3", OPS, "ops-tick.sh", "运营心跳")];
  const board = cronBoard(tasks, [
    schedule("s1", "t2", "/x/scripts/a.sh", "0 9 * * *"),
    schedule("s2", "t1", `${OPS}/xhs-backfill.mjs`, "0 8 * * *", { enabled: false }),
    schedule("s3", "t1", `${OPS}/xhs-backfill.mjs`, "0 13 * * *", { args: '{"to":"kuaishou","limit":5}' }),
    schedule("s4", "t3", `${OPS}/ops-tick.sh`, "0 * * * *"),
  ]);
  expect(board.map((g) => [g.group, g.rows.map((r) => r.schedule.id)])).toEqual([["运营", ["s3", "s4", "s2"]], ["其他", ["s1"]]]);
  expect(board[0].rows[0]).toMatchObject({ name: "全占说旧视频每天补发 5 条到小红书", script: "xhs-backfill.mjs" });
  expect(scheduleSubtitle(board[0].rows[0])).toBe("每天 13:00 · to=kuaishou limit=5");
  expect(scheduleSubtitle(board[0].rows[2])).toBe("每天 08:00 · 已暂停");
});

test("一行的运行记录：这个计划跑的和手动跑的，按时间倒序", () => {
  const job = (id: string, schedule_id: string | null, created_at: string): CronJob => ({
    id, schedule_id, created_at, status: "success", started_at: created_at, completed_at: null, duration_ms: 1, exit_code: 0, error: null, logs: "", args: "{}",
  });
  const jobs = [job("a", "s2", "2026-11-15T00:00:00Z"), job("b", null, "2026-11-23T06:00:00Z"), job("c", "s3", "2026-11-24T05:00:00Z")];
  expect(jobsOf(jobs, "s3").map((j) => j.id)).toEqual(["c", "b"]);
});

test("只转发看板用得到的 CronBox 命令，删任务之类的不放", async () => {
  const { cronInvoke } = await import("../src/main/cron");
  await expect(cronInvoke("delete_schedule", { id: "x" })).rejects.toThrow("不支持的 CronBox 命令：delete_schedule");
  await expect(cronInvoke("remove_work_dir", {})).rejects.toThrow("不支持");
});
