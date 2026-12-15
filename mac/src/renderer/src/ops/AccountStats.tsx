import { useId, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { ChartColumn, ChartLine, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PlatformMark } from "../components";
import { platformLabel } from "../creation/rules";
import { postingAccounts } from "./settings";
import type { PlatformStats, TopicAccount, TopicDetail } from "./types";
import { viewAxis, viewCount, viewIndex, viewWeek } from "./viewSeries";

const modes = [
  { id: "bars", label: "柱状图", Icon: ChartColumn },
  { id: "line", label: "折线图", Icon: ChartLine },
] as const;
type Mode = typeof modes[number]["id"];
type Week = ReturnType<typeof viewWeek>;
type Axis = ReturnType<typeof viewAxis>;

// 只给数据图形上色，文字和刻度沿用工作台的明暗主题。
const ink: Record<string, string> = {
  channels: "#ec8b36", douyin: "#159e9f", xiaohongshu: "#e85467", kuaishou: "#ed6833",
  toutiao: "#e65b50", weibo: "#e57a39", bilibili: "#e46797", youtube: "#e64956",
};

export function AccountStats({ detail, today, refreshing, onRefresh }: {
  detail: TopicDetail; today: Date; refreshing: boolean; onRefresh: () => void;
}) {
  const [mode, setMode] = useState<Mode>(() => localStorage.getItem("ops.viewsChart") === "line" ? "line" : "bars");
  const [day, setDay] = useState<number | null>(null);
  const accounts = postingAccounts(detail.plan).map(account => {
    const stats = detail.stats[account.platform];
    return { account, stats, week: viewWeek(stats?.views7d ?? [], today) };
  });
  const axis = viewAxis(Math.max(0, ...accounts.map(a => a.week.max)));

  return (
    <section aria-label="账号数据">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2>账号数据</h2>
        <span className="text-sm text-muted-foreground">按发布日期汇总公开作品的累计播放</span>
        <div role="group" aria-label="播放图表类型" className="ml-auto flex gap-0.5 rounded-lg bg-muted p-[3px]">
          {modes.map(({ id, label, Icon }) => (
            <button key={id} type="button" title={label} aria-label={label} aria-pressed={mode === id}
              className={cn("grid h-6 w-8 place-items-center rounded-md text-muted-foreground hover:text-foreground",
                mode === id && "bg-card text-foreground shadow-xs")}
              onClick={() => { setMode(id); localStorage.setItem("ops.viewsChart", id); }}>
              <Icon size={16} />
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw className={refreshing ? "animate-spin" : ""} />{refreshing ? "刷新中" : "刷新"}
        </Button>
      </div>
      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 330px), 1fr))" }}>
        {accounts.map(({ account, stats, week }) => (
          <AccountCard key={account.accountId} account={account} stats={stats} week={week}
            axis={axis} mode={mode} day={day} setDay={setDay} />
        ))}
      </div>
    </section>
  );
}

type ChartProps = {
  week: Week; axis: Axis; mode: Mode; day: number | null; setDay: (index: number | null) => void;
};

function AccountCard({ account, stats, ...chart }: ChartProps & { account: TopicAccount; stats?: PlatformStats }) {
  const { platform, nickname } = account;
  const name = platformLabel(platform);
  const delta = stats?.followersDelta30d;
  const hasViews = stats && chart.week.days.some(d => d.value != null);
  return (
    <article aria-label={name + " · " + nickname} className="@container flex flex-col rounded-xl border bg-card p-[18px] tabular-nums"
      style={{ "--series": ink[platform] ?? "var(--primary)" } as CSSProperties}>
      <div className="mb-4 flex items-center gap-2.5">
        <PlatformMark platform={platform} size={26} />
        <strong className="shrink-0 text-base font-semibold">{name}</strong>
        <span className="truncate text-sm text-muted-foreground" title={nickname}>{nickname}</span>
        {stats?.failed && <span className="ml-auto shrink-0 text-xs text-warning">{hasViews ? "刷新失败，显示已有数据" : "刷新失败"}</span>}
      </div>
      <div className={cn("grid flex-1 grid-cols-1 gap-y-4 @min-[770px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] @min-[770px]:grid-rows-[auto_1fr] @min-[770px]:gap-x-7",
        hasViews && stats.best.length > 0 ? "grid-rows-[auto_auto_1fr]" : "grid-rows-[auto_1fr]")}>
        <dl className="grid grid-cols-3 gap-x-2 @min-[770px]:col-start-2">
          <Kpi label="累计播放" value={stats?.viewsTotal} />
          <Kpi label="粉丝" value={stats?.followers} />
          <Kpi label="30 天净增粉丝" value={delta} signed />
        </dl>
        <div className="min-w-0 border-t pt-3 @min-[770px]:col-start-1 @min-[770px]:row-span-2 @min-[770px]:row-start-1 @min-[770px]:border-t-0 @min-[770px]:pt-0">
          {hasViews ? (
            <>
              <ViewsChart {...chart} name={name} />
              <div className="mt-3 flex flex-wrap justify-between gap-1.5 text-xs text-muted-foreground">
                <span title="近 30 天发布的公开作品，按单篇播放量计算">30 天播放中位数 <b className="ml-1 font-medium text-foreground">{stats.median30d.toLocaleString()}</b></span>
                <span>7 天收藏率 <b className="ml-1 font-medium text-foreground">{(stats.collectRate7d * 100).toFixed(1)}%</b></span>
              </div>
            </>
          ) : (
            <p className="grid h-full min-h-28 place-items-center text-sm text-muted-foreground">
              {stats?.loading ? "正在读取作品…" : stats?.failed ? "暂时无法读取作品，请稍后刷新" : "暂无作品数据"}
            </p>
          )}
        </div>
        {stats && stats.best.length > 0 && (
          <div className="min-w-0 border-t pt-3 @min-[770px]:col-start-2">
            <div className="mb-2.5 flex justify-between text-xs text-muted-foreground">
              <b className="font-medium">近 30 天热门作品</b><span>播放量</span>
            </div>
            <ol className="space-y-2 text-sm">
              {stats.best.map((post, i) => (
                <li key={i} className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate" title={post.title}>{post.title || "未命名作品"}</span>
                  <b className="shrink-0 font-semibold">{post.views.toLocaleString()}</b>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </article>
  );
}

function Kpi({ label, value, signed = false }: { label: string; value?: number | null; signed?: boolean }) {
  const prefix = signed && value != null && value > 0 ? "+" : "";
  const exact = value == null ? "—" : prefix + value.toLocaleString();
  return (
    <div className="min-w-0">
      <dt className="mb-0.5 text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-[clamp(17px,5.7cqw,22px)] font-semibold tracking-tight whitespace-nowrap",
        signed && value && (value > 0 ? "text-success" : "text-destructive"))}
        title={exact} aria-label={exact}>
        {value != null && exact.length > 8 ? prefix + viewCount(value) : exact}
      </dd>
    </div>
  );
}

function ViewsChart({ week, axis, mode, day, setDay, name }: ChartProps & { name: string }) {
  const gradient = useId();
  const { days, peak, total } = week;
  const active = day ?? peak;
  const point = active == null ? null : days[active];
  const x = (i: number) => (i + 0.5) * 100;
  const y = (n: number) => 100 - n / axis.ceiling * 100;
  const points = days.flatMap(({ value }, i) => value == null ? [] : [{ x: x(i), y: y(value) }]);
  const series = points.map(p => p.x + "," + p.y).join(" ");
  const shortDate = (i: number) => days[i].date.slice(5).replace("-", "/");
  const speak = (i: number) => shortDate(i) + "，" + (days[i].value == null ? "暂无数据" : days[i].value.toLocaleString() + " 次播放");

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    setDay(viewIndex(event.clientX - left, width));
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const current = active ?? 6;
    const moves: Record<string, number> = {
      ArrowLeft: current - 1, ArrowDown: current - 1, ArrowRight: current + 1, ArrowUp: current + 1, Home: 0, End: 6,
    };
    if (event.key === "Escape") { setDay(null); return; }
    if (moves[event.key] == null) return;
    event.preventDefault();
    setDay(Math.max(0, Math.min(6, moves[event.key])));
  }

  return (
    <div>
      <div className="flex items-baseline justify-between gap-1 whitespace-nowrap">
        <span className="text-xs font-medium @min-[340px]:text-sm" title={total.toLocaleString() + " 次播放"}>
          近 7 天播放 <b className="ml-1 text-sm font-semibold @min-[340px]:text-base">{viewCount(total)}</b>
        </span>
        {point && active != null && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground @min-[340px]:gap-1.5">
            <span className="size-1.5 rounded-full bg-(--series)" />
            {day == null && "峰值 "}{shortDate(active)}
            <b className="text-xs font-semibold text-foreground @min-[340px]:text-sm">{point.value?.toLocaleString() ?? "—"}</b>
          </span>
        )}
      </div>
      <div className="relative mt-5 ml-[40px] h-[136px] text-caption text-muted-foreground">
        <div className="absolute inset-x-0 top-0 bottom-6" aria-hidden="true">
          {axis.ticks.map(tick => (
            <div key={tick} className={cn("absolute inset-x-0 border-t", tick > 0 ? "border-dashed border-foreground/10" : "border-foreground/15")}
              style={{ top: y(tick) + "%" }}>
              <span className="absolute right-full -translate-y-1/2 pr-2 whitespace-nowrap">{viewCount(tick)}</span>
            </div>
          ))}
        </div>
        <div role="slider" aria-label={name + "按发布日期查看播放量"} aria-valuemin={0} aria-valuemax={6}
          aria-valuenow={active ?? 6} aria-valuetext={speak(active ?? 6)} tabIndex={0}
          className="absolute inset-0 cursor-crosshair rounded-sm outline-offset-4 focus-visible:outline-2"
          onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setDay(null)}
          onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setDay(peak ?? 6); }}
          onBlur={() => setDay(null)} onKeyDown={navigate}>
          {mode === "line" && points.length > 1 && (
            <svg className="absolute inset-x-0 top-0 h-[calc(100%-24px)] w-full overflow-visible" viewBox="0 0 700 100"
              preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor="var(--series)" stopOpacity="0.22" />
                  <stop offset="1" stopColor="var(--series)" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              <polygon points={points[0].x + ",100 " + series + " " + points[points.length - 1].x + ",100"} fill={"url(#" + gradient + ")"} />
              <polyline points={series} vectorEffect="non-scaling-stroke" stroke="var(--series)" strokeWidth="2.25"
                strokeLinejoin="round" strokeLinecap="round" fill="none" />
            </svg>
          )}
          <div className="grid h-full grid-cols-7" aria-hidden="true">
            {days.map(({ date, value }, i) => (
              <div className="grid grid-rows-[1fr_24px]" key={date}>
                <div className="relative flex items-end justify-center">
                  {day === i && <span className="absolute inset-y-0 border-l border-dashed border-foreground/30" />}
                  {value != null && (mode === "bars" && value > 0 ? (
                    <div className={cn("relative w-[53%] max-w-[36px] rounded-t-[4px] bg-(--series) motion-safe:transition-opacity",
                      active !== i && (day == null ? "opacity-45" : "opacity-30"))}
                      style={{ height: 100 - y(value) + "%" }} />
                  ) : (
                    <div className={cn("absolute translate-y-1/2 rounded-full border-2",
                      active === i ? "size-3 border-card bg-(--series) ring-4 ring-(--series)/15" : "size-[7px] border-(--series) bg-card")}
                      style={{ bottom: 100 - y(value) + "%" }} />
                  ))}
                </div>
                <span className={cn("self-end text-center", active === i && "font-semibold text-foreground")}>
                  {i === 6 ? "今天" : shortDate(i)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
