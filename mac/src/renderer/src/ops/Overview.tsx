import { ArrowUpRight, RefreshCw } from "lucide-react";
/** 概览 tab：先看账号数据，再看今天发什么，最后是接下来几天。疑似限流放最上面 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { PlatformMark } from "../components";
import { platformLabel } from "../creation/rules";
import { itemsOn, localDate, nextAction, nextDays, timeOf } from "./board";
import { BTN, Cover, PlatformBadge, StatusChip, useMedia } from "./parts";
import type { OpsItem, PlatformStats, TopicDetail } from "./types";
import { postingAccounts } from "./settings";
import { DayColumns } from "./WeekCalendar";

const H2 = "mb-[12px] flex items-baseline gap-[10px] text-base font-semibold";
const SUB = "text-sm font-normal text-muted-foreground";

export function Overview({ detail, onOpen, onSchedule, refreshing, onRefresh }: {
  refreshing: boolean; onRefresh: () => void;
  detail: TopicDetail; onOpen: (id: string, redo?: boolean) => void; onSchedule: () => void;
}) {
  const now = new Date();
  const today = localDate(now);
  const todays = itemsOn(detail.items, today);
  const next = nextDays(now, 5);
  const upcoming = detail.items.filter((i) => { const d = (i.postAt || i.date).slice(0, 10); return d >= next[0].date && d <= next[4].date; });
  const media = useMedia([...todays, ...upcoming]);
  const pending = detail.items.filter(i => nextAction(i, detail.autoPublish) === "confirm");
  return (
    <div className="flex flex-col gap-[26px]">
      {pending.length > 0 && (
        <button className="flex items-center gap-3 rounded-xl border p-4 text-left hover:bg-muted" onClick={() => onOpen(pending[0].id)}>
          <span className="size-2 rounded-full bg-warning" /><b className="text-base">待你确认 {pending.length} 条</b>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{pending[0].title || pending[0].topic}</span>
          <span className="font-medium">去确认</span>
        </button>
      )}
      {detail.limits.map((l) => {
        const url = detail.items.find((i) => i.id === l.itemId)?.posts[l.platform]?.url;
        return (
          <div key={l.itemId + l.platform} className="flex items-center gap-[12px] rounded-xl border border-destructive/30 bg-fill-destructive px-[16px] py-[12px] text-sm">
            <b className="text-destructive">疑似限流</b>
            <button type="button" className="min-w-0 truncate text-left hover:underline" onClick={() => onOpen(l.itemId)}>{platformLabel(l.platform)}「{l.title}」发出后播放远低于平时</button>
            {url && <a href={url} className="ml-auto shrink-0 text-sm text-primary">在平台打开 <ArrowUpRight size={14} className="inline" /></a>}
          </div>
        );
      })}

      <section>
        <div className={H2}>
          <h2>账号数据</h2><small className={SUB}>公开作品 · 按发布日期统计播放</small>
          <Button variant="ghost" size="sm" className="ml-auto" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw className={refreshing ? "animate-spin" : ""} />{refreshing ? "刷新中" : "刷新"}
          </Button>
        </div>
        <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))" }}>
          {postingAccounts(detail.plan).map((a) => <AccountCard key={a.accountId} platform={a.platform} nickname={a.nickname} stats={detail.stats[a.platform]} />)}
        </div>
      </section>

      <section>
        <h2 className={H2}>今天 <small className={SUB}>{today.slice(5)} · {todays.length} 条</small></h2>
        <Direction text={detail.direction.text} planAt={detail.plan.planAt} />
        {todays.length === 0
          ? <div className="py-[32px] text-center text-sm text-muted-foreground">今天没有排期</div>
          : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
              {todays.map((i) => (
                <TodayCard key={i.id} item={i} cover={media[i.id]?.cover} autoPublish={detail.autoPublish} onOpen={() => onOpen(i.id)}
                  onRedo={() => onOpen(i.id, true)} />
              ))}
            </div>
          )}
      </section>

      <section>
        <h2 className={H2}>接下来 <small className={SUB}>明天起 5 天</small>
          <button type="button" className="ml-auto text-sm font-normal text-primary hover:underline" onClick={onSchedule}>看完整排期</button>
        </h2>
        <DayColumns days={next} items={upcoming} autoPublish={detail.autoPublish} media={media} planAt={detail.plan.planAt} onOpen={onOpen} />
      </section>
    </div>
  );
}

function AccountCard({ platform, nickname, stats }: { platform: string; nickname: string; stats?: PlatformStats }) {
  const views = stats?.views7d ?? [];
  const top = Math.max(1, ...views);
  const now = new Date();
  const label = (k: number) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (views.length - 1 - k))).slice(5);
  const short = (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(1)}万` : v.toLocaleString());
  const delta = stats?.followersDelta30d;
  const total = views.reduce((a, b) => a + b, 0);
  return (
    <div className="rounded-xl border bg-background p-[16px]">
      <div className="flex items-center gap-[10px]">
        <PlatformMark platform={platform} size={28} />
        <b className="text-sm">{platformLabel(platform)} · {nickname}</b>
      </div>
      {stats?.failed && <p className="mt-2 text-xs text-muted-foreground">刷新失败，暂时只能显示已有数据</p>}
      <div className="my-[14px] grid grid-cols-3">
        <Kpi label="累计播放" value={stats?.viewsTotal?.toLocaleString() ?? "—"} />
        <Kpi label="粉丝" value={stats?.followers?.toLocaleString() ?? "—"} />
        <Kpi label="30 天净增粉丝" value={delta == null ? "—" : delta.toLocaleString(undefined, { signDisplay: "exceptZero" })} />
      </div>
      {!stats || !views.length ? <p className="py-6 text-center text-sm text-muted-foreground">{stats?.loading ? "正在读取作品…" : "暂无作品数据"}</p> : (
        <>
          <div className="my-[14px] grid grid-cols-3">
            <Kpi label="近 7 天播放" value={total >= 10000 ? (total / 10000).toFixed(1) : total.toLocaleString()} unit={total >= 10000 ? "万" : ""} />
            <Kpi label="30 天中位" value={stats.median30d.toLocaleString()} />
            <Kpi label="7 天收藏率" value={(stats.collectRate7d * 100).toFixed(1)} unit="%" />
          </div>
          <div className="flex h-[96px] items-end gap-[6px]">
            {views.map((v, k) => (
              <div key={k} className="grid h-full flex-1 grid-rows-[1fr_auto] text-center">
                <div className="relative flex items-end">
                  <div className="w-full" style={{ height: `${Math.max(3, (v / top) * 78)}%` }}>
                    <em className="block -mt-4 h-4 text-caption not-italic text-muted-foreground tabular-nums">{short(v)}</em>
                    <i className="block h-full rounded-t-sm" style={{ background: v === top ? "var(--primary)" : "var(--fill-strong)" }} />
                  </div>
                </div>
                <small className="text-caption text-muted-foreground tabular-nums">{label(k)}</small>
              </div>
            ))}
          </div>
          {stats.best.length > 0 && (
            <div className="mt-4 border-t pt-3">
              <b className="text-xs text-muted-foreground">近 30 天播放最高</b>
              <ol className="mt-2 flex flex-col gap-2 text-sm">
                {stats.best.map((b, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="min-w-0 flex-1 truncate" title={b.title}>{b.title || "未命名作品"}</span>
                    <b className="tabular-nums">{b.views.toLocaleString()}</b>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <small className="block text-xs text-muted-foreground">{label}</small>
      <b className="text-xl font-semibold tabular-nums">{value}</b>{unit && <i className="ml-[2px] text-sm not-italic text-muted-foreground">{unit}</i>}
    </div>
  );
}

/** 今天的方向：默认一行，点开看全文 */
function Direction({ text, planAt }: { text: string; planAt: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return <div className="mb-[14px] rounded-lg bg-muted px-[14px] py-[10px] text-sm text-muted-foreground">运营 AI 还没写今天的方向（每天 {planAt} 排第二天）</div>;
  return (
    <button type="button" onClick={() => setOpen(!open)} className="mb-[14px] block w-full rounded-lg bg-muted px-[14px] py-[10px] text-left text-sm">
      <b className="mr-[6px]">今天的方向</b>
      {open
        ? <span className="mt-[6px] block whitespace-pre-line leading-[1.7]">{text}</span>
        : <span className="text-muted-foreground">{text.split("\n")[0]} <span className="text-primary">展开</span></span>}
    </button>
  );
}

function TodayCard({ item, cover, autoPublish, onOpen, onRedo }: {
  item: OpsItem; cover?: string; autoPublish: boolean; onOpen: () => void; onRedo: () => void;
}) {
  const action = nextAction(item, autoPublish);
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === "Enter" && onOpen()}
      className="flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-background transition-shadow hover:shadow-lg">
      <Cover item={item} src={cover} className="aspect-[3/4] max-h-[250px] w-full" />
      <div className="flex flex-1 flex-col px-[14px] pb-[14px] pt-[12px]">
        <div className="flex items-center justify-between text-sm"><b className="tabular-nums">{timeOf(item.postAt)}</b><StatusChip item={item} autoPublish={autoPublish} /></div>
        <div className="mb-[8px] mt-[6px] line-clamp-2 text-base font-semibold leading-[1.4]">{item.title || item.topic}</div>
        <div className="mt-auto flex flex-wrap gap-[6px]">
          {Object.keys(item.copy).map((p) => <PlatformBadge key={p} platform={p} />)}
          {item.category && <span className="rounded-full bg-muted px-[7px] text-caption leading-[20px] text-muted-foreground">{item.category}</span>}
        </div>
        {action !== "none" && (
          <div className="mt-[10px] flex gap-[6px]" onClick={(e) => e.stopPropagation()}>
            {action === "confirm" && <Button variant="outline" className={BTN + " flex-1"} onClick={onOpen}>去确认</Button>}
            {action === "redo" && <Button variant="outline" className={BTN + " flex-1"} onClick={onRedo}>重做</Button>}
            {action === "retry" && <Button variant="outline" className={BTN + " flex-1"} onClick={onOpen}>查看重发</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
