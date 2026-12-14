/** 定时模式：本机 CronBox 的定时任务看板。左边是计划列表（运营脚本在前），右边是选中那条：开关、立即运行、
 *  改时间和参数、最近的运行记录（点开看日志）。数据经主进程转发到 CronBox 本机服务（main/cron.ts） */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { cronBoard, describeCron, jobsOf, scheduleSubtitle, type CronJob, type CronRow, type CronSchedule, type CronTask } from "@shared/cron";
import { invoke } from "../api";
import { IconButton } from "../components";

const STORAGE_KEY = "cron.schedule";
const ITEM = "flex items-start gap-[8px] w-full min-h-[32px] bg-transparent py-[6px] px-[10px] rounded-[8px] text-left text-[13px] font-normal";
const SECTION = "text-fg-muted text-[12px] font-normal pt-[14px] px-[8px] pb-[4px]";
const LABEL = "text-fg-muted text-[12px] mb-[6px]";

const cron = <T,>(command: string, args?: Record<string, unknown>) => invoke<T>("cron:invoke", command, args);

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const seconds = (ms: number | null) => ms === null ? "" : ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;

const JOB_STATUS: Record<string, [string, string]> = {
  success: ["成功", "text-ok"], failure: ["失败", "text-bad"], failed: ["失败", "text-bad"], running: ["运行中", "text-brand"],
  pending: ["排队", "text-fg-muted"], cancelled: ["已取消", "text-fg-muted"], skipped: ["跳过", "text-fg-muted"],
};

export function CronMode({ active }: { active: boolean }) {
  const [tasks, setTasks] = useState<CronTask[]>([]);
  const [schedules, setSchedules] = useState<CronSchedule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY));

  const load = useCallback(async () => {
    try {
      const [t, s] = await Promise.all([cron<CronTask[]>("list_tasks"), cron<CronSchedule[]>("list_schedules")]);
      setTasks(t);
      setSchedules(s);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [active, load]);

  const board = useMemo(() => cronBoard(tasks, schedules), [tasks, schedules]);
  const rows = board.flatMap((g) => g.rows);
  const row = rows.find((r) => r.schedule.id === selected) ?? rows[0] ?? null;
  const select = (id: string) => {
    setSelected(id);
    localStorage.setItem(STORAGE_KEY, id);
  };

  return (
    <div className="h-full flex">
      <nav className="w-[240px] flex-none bg-side border-r-[0.5px] border-line pt-[6px] px-[10px] pb-[10px] flex flex-col gap-px overflow-y-auto">
        {board.map((g) => (
          <div key={g.group} className="contents">
            <div className={SECTION}>{g.group}</div>
            {g.rows.map((r) => (
              <button key={r.schedule.id} className={cn(ITEM, r.schedule.id === row?.schedule.id && "bg-select")} title={r.schedule.script_path} onClick={() => select(r.schedule.id)}>
                <i className={cn("mt-[6px] inline-block size-[7px] shrink-0 rounded-full", r.schedule.enabled ? "bg-ok" : "border border-fg-muted")} />
                <span className="flex-1 min-w-0">
                  <span className={cn("block truncate", !r.schedule.enabled && "text-fg-muted")}>{r.name}</span>
                  <span className="block truncate text-fg-muted text-[11px]">{scheduleSubtitle(r)}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="flex-1 min-w-0 flex flex-col bg-panel">
        {error && <div className="border-b-[0.5px] border-line bg-destructive/10 px-[20px] py-[8px] text-[13px] text-destructive">{error}</div>}
        {row ? <Detail key={row.schedule.id} row={row} active={active} reload={load} onError={setError} /> : (
          <div className="m-auto text-[14px] text-fg-muted">{error ? "" : "CronBox 里还没有定时任务"}</div>
        )}
      </div>
    </div>
  );
}

function Detail({ row, active, reload, onError }: { row: CronRow; active: boolean; reload: () => Promise<void>; onError: (e: string | null) => void }) {
  const s = row.schedule;
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [expr, setExpr] = useState(s.cron_expr);
  const [args, setArgs] = useState(s.args);
  const [upcoming, setUpcoming] = useState<string[]>([]);
  const [exprError, setExprError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      onError(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadJobs = useCallback(async () => {
    const list = await cron<CronJob[]>("list_jobs_for_script", { scriptPath: row.script, baseDir: s.base_dir, limit: 30 }).catch(() => null);
    if (list) setJobs(jobsOf(list, s.id));
  }, [row.script, s.base_dir, s.id]);
  // 有在跑的就 3 秒刷一次，日志跟着长；没有就 20 秒
  const running = jobs.some((j) => j.status === "running" || j.status === "pending");
  useEffect(() => {
    if (!active) return;
    void loadJobs();
    const timer = setInterval(loadJobs, running ? 3_000 : 20_000);
    return () => clearInterval(timer);
  }, [active, loadJobs, running]);

  useEffect(() => {
    const t = setTimeout(() => {
      void cron<string[]>("upcoming_runs", { cronExpr: expr, timezone: s.timezone, count: 3 })
        .then((list) => { setUpcoming(list); setExprError(null); })
        .catch((e) => { setUpcoming([]); setExprError(e instanceof Error ? e.message : String(e)); });
    }, 300);
    return () => clearTimeout(t);
  }, [expr, s.timezone]);

  const argsValid = (() => { try { return typeof JSON.parse(args) === "object"; } catch { return false; } })();
  const dirty = expr.trim() !== s.cron_expr || args.trim() !== s.args;

  return (
    <>
      <div className="h-[52px] flex-none flex items-center gap-[10px] px-[20px] border-b-[0.5px] border-line [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
        <div className="flex-1 min-w-0 flex flex-col [-webkit-app-region:drag]">
          <span className="truncate text-[13px] font-semibold">{row.name}</span>
          <span className="truncate text-fg-muted font-mono text-[11px]" title={s.script_path}>{s.script_path}</span>
        </div>
        <label className="flex items-center gap-[6px] text-[12px] text-fg-muted">
          {s.enabled ? "已启用" : "已暂停"}
          <Switch checked={s.enabled} disabled={busy} onCheckedChange={(on) => act(async () => { await cron("set_schedule_enabled", { id: s.id, enabled: on }); await reload(); })} />
        </label>
        <Button className="h-[30px] px-[12px] text-[13px]" disabled={busy} onClick={() => act(async () => {
          await cron("run_now", { scriptPath: row.script, baseDir: s.base_dir, args: s.args });
          await loadJobs();
        })}>立即运行</Button>
        <IconButton icon="refresh" label="刷新" onClick={() => { void reload(); void loadJobs(); }} />
      </div>
      <div className="flex-1 min-h-0 overflow-auto px-[24px] py-[18px] flex flex-col gap-[22px]">
        <div className="grid grid-cols-[1fr_1fr] gap-[18px]">
          <div>
            <div className={LABEL}>时间（cron，{s.timezone}）</div>
            <Input className="h-[32px] font-mono text-[13px]" value={expr} onChange={(e) => setExpr(e.target.value)} />
            <div className={cn("mt-[6px] text-[12px]", exprError ? "text-bad" : "text-fg-muted")}>
              {exprError ?? `${describeCron(expr)} · 接下来：${upcoming.map(when).join("，")}`}
            </div>
          </div>
          <div>
            <div className={LABEL}>参数（JSON，脚本里读 ARG_*）</div>
            <Textarea className="min-h-[32px] font-mono text-[13px]" rows={2} value={args} onChange={(e) => setArgs(e.target.value)} />
            {!argsValid && <div className="mt-[6px] text-[12px] text-bad">不是 JSON 对象</div>}
          </div>
        </div>
        {dirty && (
          <div className="flex gap-[8px] -mt-[8px]">
            <Button className="h-[30px] px-[12px] text-[13px]" disabled={busy || !!exprError || !argsValid}
              onClick={() => act(async () => { await cron("update_schedule", { id: s.id, cronExpr: expr.trim(), args: args.trim() }); await reload(); })}>保存</Button>
            <Button variant="ghost" className="h-[30px] px-[12px] text-[13px]" onClick={() => { setExpr(s.cron_expr); setArgs(s.args); }}>还原</Button>
          </div>
        )}
        <div className="text-[12px] text-fg-muted">上次运行 {when(s.last_run_at)} · 下次 {s.enabled ? when(s.next_run_at) : "暂停中"}</div>
        <div>
          <div className={LABEL}>运行记录（这个计划的，和这个脚本手动跑的）</div>
          {jobs.length === 0 && <div className="text-[13px] text-fg-muted py-[8px]">还没跑过</div>}
          <div className="flex flex-col">
            {jobs.map((j) => {
              const [label, color] = JOB_STATUS[j.status] ?? [j.status, "text-fg-muted"];
              return (
                <div key={j.id} className="border-b-[0.5px] border-line">
                  <button className="w-full flex items-center gap-[12px] py-[7px] px-[4px] text-left text-[13px] bg-transparent" onClick={() => setOpen(open === j.id ? null : j.id)}>
                    <span className={cn("w-[48px] flex-none", color)}>{label}</span>
                    <span className="w-[110px] flex-none text-fg-muted">{when(j.started_at ?? j.created_at)}</span>
                    <span className="w-[64px] flex-none text-fg-muted">{seconds(j.duration_ms)}</span>
                    <span className="flex-1 min-w-0 truncate text-fg-muted text-[12px]">{j.schedule_id ? "" : "手动 · "}{j.error ?? j.logs.trim().split("\n").pop()}</span>
                    {j.status === "running" && (
                      <span role="button" className="text-[12px] text-bad" onClick={(e) => { e.stopPropagation(); void act(async () => { await cron("cancel_job", { id: j.id }); await loadJobs(); }); }}>停止</span>
                    )}
                  </button>
                  {open === j.id && (
                    <pre className="mb-[8px] max-h-[360px] overflow-auto rounded-[8px] bg-soft p-[10px] font-mono text-[12px] leading-[1.5] whitespace-pre-wrap">{j.logs || j.error || "（没有输出）"}</pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
