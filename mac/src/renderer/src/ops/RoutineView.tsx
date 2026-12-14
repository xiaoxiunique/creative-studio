import { ArrowUpRight } from "lucide-react";
/** 运营里的「日常任务」主题（公众号、微博、补发快手）：概览、执行记录、计划、数据四个 tab。
 *  数据经主进程 routine:detail 读 CronBox 和各项目自己的文件，30 秒刷新；这里只读，发布、暂停用 CronBox 客户端 */
import { useEffect, useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { RoutineDetail, RoutineEntry, RoutineId, RoutineRun } from "@shared/routines";
import { invoke } from "../api";

type View = "overview" | "runs" | "plan" | "data";

const TAB = "flex-none px-[12px] text-sm";
const H2 = "mb-[12px] flex items-baseline gap-[10px] text-base font-semibold";
const SUB = "text-sm font-normal text-muted-foreground";
const CARD = "overflow-hidden rounded-xl border border-border bg-card";
const ROW = "flex items-start gap-[12px] border-b border-border px-[14px] py-[9px] text-sm last:border-b-0";

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit", weekday: "short" });
const seconds = (ms: number | null) => ms === null ? "" : ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.round(ms / 60_000)} 分钟`;
const RUN_STATUS: Record<string, { label: string; color: string }> = {
  success: { label: "成功", color: "text-success" },
  failure: { label: "失败", color: "text-destructive" },
  failed: { label: "失败", color: "text-destructive" },
  running: { label: "在跑", color: "text-primary" },
  queued: { label: "排队", color: "text-muted-foreground" },
  skipped: { label: "跳过", color: "text-muted-foreground" },
  cancelled: { label: "取消了", color: "text-muted-foreground" },
};
const runStatus = (status: string) => RUN_STATUS[status] ?? { label: status, color: "text-muted-foreground" };
const PLAN_STATUS: Record<string, string> = { drafted: "草稿存好了", writing: "正在写", todo: "待写" };

export function useRoutineDetail(id: RoutineId) {
  const [detail, setDetail] = useState<RoutineDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setDetail(null);
    const load = () => void invoke<RoutineDetail>("routine:detail", id)
      .then((value) => { if (alive) { setDetail(value); setError(null); } })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)); });
    load();
    const timer = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, [id]);
  return { detail, error };
}

export function RoutineView({ id }: { id: RoutineId }) {
  const { detail, error } = useRoutineDetail(id);
  const [view, setView] = useState<View>("overview");
  if (!detail) return <div className="m-auto text-sm text-muted-foreground">{error ? "无法读取任务" : "加载中…"}</div>;
  return (
    <>
      <Tabs value={view} onValueChange={(value) => setView(value as View)} className="shrink-0 border-b px-[24px]">
        <TabsList variant="line" className="h-[42px] gap-[4px] p-0 group-data-horizontal/tabs:h-[42px]">
          <TabsTrigger value="overview" className={TAB}>
            概览{detail.attention.length > 0 && <span className="ml-[4px] rounded-full bg-fill-warning px-[6px] text-caption font-semibold leading-[18px] text-warning">{detail.attention.length} 待处理</span>}
          </TabsTrigger>
          <TabsTrigger value="runs" className={TAB}>执行记录</TabsTrigger>
          <TabsTrigger value="plan" className={TAB}>计划<span className="ml-[4px] rounded-full bg-muted px-[6px] text-caption font-semibold leading-[18px] text-muted-foreground">{detail.plan.length}</span></TabsTrigger>
          <TabsTrigger value="data" className={TAB}>数据</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="min-h-0 flex-1 overflow-auto px-6 pb-[40px] pt-[22px]">
        {detail.problems.length > 0 && (
          <div className="mb-[18px] rounded-xl border border-destructive/30 bg-fill-destructive px-[16px] py-[10px] text-sm text-destructive">
            <details className="wrap-anywhere"><summary>部分任务数据加载失败 · 详情</summary>{detail.problems.join("；")}</details>
          </div>
        )}
        {view === "overview" && <Overview detail={detail} />}
        {view === "runs" && <Runs runs={detail.runs} />}
        {view === "plan" && <Plan detail={detail} />}
        {view === "data" && <Data detail={detail} />}
      </div>
    </>
  );
}

function Overview({ detail }: { detail: RoutineDetail }) {
  return (
    <div className="flex flex-col gap-[26px]">
      {detail.attention.length > 0 && (
        <section>
          <h2 className={H2}>需要你处理 <small className={SUB}>{detail.attention.length} 件</small></h2>
          <div className="flex flex-col gap-[8px]">
            {detail.attention.map((text) => (
              <div key={text} className="rounded-xl border border-warning/30 bg-fill-warning px-[16px] py-[10px] text-sm">{text}</div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className={H2}>每天的任务 <small className={SUB}>每天自动运行</small></h2>
        <div className={CARD}>
          {detail.steps.map((step) => (
            <div key={step.label} className={ROW}>
              <div className="w-[150px] shrink-0 font-medium">{step.label}</div>
              {step.missing ? <div className="text-destructive">没有找到这个定时任务</div> : (
                <>
                  <div className="w-[160px] shrink-0 text-muted-foreground">{step.cron}{step.enabled ? "" : " · 已暂停"}</div>
                  <div className="min-w-0 flex-1">
                    {step.lastRun
                      ? <>上次 {when(step.lastRun.startedAt)} <span className={runStatus(step.lastRun.status).color}>{runStatus(step.lastRun.status).label}</span></>
                      : <span className="text-muted-foreground">还没跑过</span>}
                  </div>
                  <div className="shrink-0 text-muted-foreground">下次 {when(step.nextRunAt)}</div>
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className={H2}>今天的产出 <small className={SUB}>{detail.today.length} 条</small></h2>
        {detail.today.length === 0
          ? <div className="text-sm text-muted-foreground">今天还没有产出（0 条）。</div>
          : <Entries entries={detail.today} />}
      </section>

      <section>
        <h2 className={H2}>接下来 <small className={SUB}>{detail.planNote ?? `队列里还有 ${detail.plan.length} 篇`}</small></h2>
        <PlanRows detail={detail} limit={5} />
      </section>
    </div>
  );
}

function Entries({ entries }: { entries: RoutineEntry[] }) {
  return (
    <div className={CARD}>
      {entries.map((entry, index) => (
        <div key={`${entry.title}-${index}`} className={ROW}>
          <span className="w-[96px] shrink-0 tabular-nums text-muted-foreground">{when(entry.at)}</span>
          <div className="min-w-0 flex-1">
            {entry.url ? <a href={entry.url} className="hover:underline">{entry.title} <ArrowUpRight size={14} className="inline" /></a> : entry.title}
            {entry.note && <div className="text-xs text-destructive">{entry.note}</div>}
          </div>
          {entry.links?.map((link) => <a key={link.url} href={link.url} className="shrink-0 text-xs text-primary">{link.label} <ArrowUpRight size={14} className="inline" /></a>)}
        </div>
      ))}
    </div>
  );
}

function PlanRows({ detail, limit }: { detail: RoutineDetail; limit?: number }) {
  const rows = limit ? detail.plan.slice(0, limit) : detail.plan;
  if (rows.length === 0) return <div className="text-sm text-muted-foreground">队列空了（0 篇），该补关键词了。</div>;
  return (
    <div className={CARD}>
      {rows.map((entry, index) => (
        <div key={`${entry.title}-${index}`} className={ROW}>
          <span className="w-[96px] shrink-0 tabular-nums text-muted-foreground">{entry.date ? dayOf(entry.date + "T00:00:00") : "—"}</span>
          <span className="min-w-0 flex-1">{entry.title}</span>
          <span className={cn("shrink-0 text-xs", entry.status === "drafted" ? "text-warning" : "text-muted-foreground")}>{PLAN_STATUS[entry.status] ?? "待补"}</span>
        </div>
      ))}
    </div>
  );
}

function Runs({ runs }: { runs: RoutineRun[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (runs.length === 0) return <div className="text-sm text-muted-foreground">还没有运行记录（0 次）。</div>;
  return (
    <div className={CARD}>
      {runs.map((run, index) => {
        const newDay = index === 0 || (runs[index - 1].startedAt ?? "").slice(0, 10) !== (run.startedAt ?? "").slice(0, 10);
        const status = runStatus(run.status);
        return (
          <div key={run.id}>
            {newDay && run.startedAt && <div className="border-b border-border bg-muted px-[14px] py-[5px] text-xs font-medium text-muted-foreground">{dayOf(run.startedAt)}</div>}
            <button type="button" className={cn(ROW, "w-full text-left hover:bg-muted")} onClick={() => setOpen(open === run.id ? null : run.id)}>
              <span className="w-[96px] shrink-0 tabular-nums text-muted-foreground">{when(run.startedAt)}</span>
              <span className="w-[150px] shrink-0">{run.label}</span>
              <span className={cn("w-[56px] shrink-0 font-medium", status.color)}>{status.label}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">查看详情</span>
              <span className="shrink-0 text-xs text-muted-foreground">{seconds(run.durationMs)}</span>
            </button>
            {open === run.id && (
              <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-all border-b border-border bg-muted px-[14px] py-[10px] text-xs leading-[1.5]">{[run.error, run.logs.trim()].filter(Boolean).join("\n") || "（没有输出）"}</pre>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Plan({ detail }: { detail: RoutineDetail }) {
  return (
    <section>
      <h2 className={H2}>计划 <small className={SUB}>{detail.planNote ?? `一天一篇，${detail.plan.length} 篇`}</small></h2>
      <PlanRows detail={detail} />
    </section>
  );
}

function Data({ detail }: { detail: RoutineDetail }) {
  return (
    <div className="flex flex-col gap-[26px]">
      {detail.stats && (
        <section>
          <h2 className={H2}>每篇的数据 <small className={SUB}>发出后 2 小时、24 小时、72 小时各记一次</small></h2>
          {detail.stats.rows.length === 0 ? <div className="text-sm text-muted-foreground">还没有数据（0 篇）。</div> : (
            <div className={CARD}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted text-left text-xs text-muted-foreground">
                    <th className="px-[14px] py-[7px] font-medium">文章</th>
                    {detail.stats.columns.map((column) => <th key={column} className="px-[8px] py-[7px] text-right font-medium">{column}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {detail.stats.rows.map((row) => (
                    <tr key={row.title} className="border-b border-border last:border-b-0">
                      <td className="max-w-[320px] truncate px-[14px] py-[8px]">{row.url ? <a href={row.url} className="hover:underline">{row.title}</a> : row.title}</td>
                      {row.cells.map((cell, index) => <td key={index} className="px-[8px] py-[8px] text-right tabular-nums">{cell}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {detail.statsNote && <div className="text-sm text-muted-foreground">{detail.statsNote}</div>}

      {detail.replies && (
        <section>
          <h2 className={H2}>微博回复 <small className={SUB}>每日统计</small></h2>
          {detail.replies.length === 0 ? <div className="text-sm text-muted-foreground">还没有记录（0 天）。</div> : (
            <div className={CARD}>
              {detail.replies.map((day) => (
                <div key={day.day} className={ROW}>
                  <span className="w-[96px] shrink-0 text-muted-foreground">{dayOf(day.day + "T00:00:00")}</span>
                  <span className="flex-1">候选 {day.candidates} 条 · 发了 {day.sent} 条 · 跳过 {day.passed} 条</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section>
        <h2 className={H2}>{detail.id === "kuaishou-backfill" ? "已补发" : "已发"} <small className={SUB}>{detail.published.length} 条</small></h2>
        {detail.published.length === 0 ? <div className="text-sm text-muted-foreground">还没有（0 条）。</div> : <Entries entries={detail.published} />}
      </section>

      {detail.failed && detail.failed.length > 0 && (
        <section>
          <h2 className={H2}>失败的 <small className={SUB}>{detail.failed.length} 条 · 还在待补里，下次照样会补</small></h2>
          <Entries entries={detail.failed} />
        </section>
      )}
    </div>
  );
}
