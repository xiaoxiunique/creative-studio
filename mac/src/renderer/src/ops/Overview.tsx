/** 概览 tab：先看账号数据，再看今天发什么，最后是接下来几天。疑似限流放最上面 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { platformColor, platformLabel } from "../creation/rules";
import * as client from "./client";
import { itemsOn, localDate, nextAction, nextDays, retryable, timeOf } from "./board";
import { BTN, Cover, PlatformBadge, StatusChip, useMedia } from "./parts";
import type { OpsItem, PlatformStats, TopicDetail } from "./types";
import { DayColumns } from "./WeekCalendar";

type Act = (f: () => Promise<unknown>) => Promise<void>;

const H2 = "mb-[12px] flex items-baseline gap-[10px] text-[16px] font-semibold";
const SUB = "text-[13px] font-normal text-muted-foreground";

export function Overview({ detail, onOpen, onSchedule, act }: { detail: TopicDetail; onOpen: (id: string) => void; onSchedule: () => void; act: Act }) {
  const now = new Date();
  const today = localDate(now);
  const todays = itemsOn(detail.items, today);
  const next = nextDays(now, 5);
  const upcoming = detail.items.filter((i) => { const d = (i.postAt || i.date).slice(0, 10); return d >= next[0].date && d <= next[4].date; });
  const media = useMedia([...todays, ...upcoming]);
  const name = detail.plan.name;
  return (
    <div className="flex flex-col gap-[26px]">
      {detail.limits.map((l) => {
        const url = detail.items.find((i) => i.id === l.itemId)?.posts[l.platform]?.url;
        return (
          <div key={l.itemId + l.platform} className="flex items-center gap-[12px] rounded-[12px] border border-bad/30 bg-fill-bad px-[16px] py-[12px] text-[14px]">
            <b className="text-bad">疑似限流</b>
            <button type="button" className="min-w-0 truncate text-left hover:underline" onClick={() => onOpen(l.itemId)}>{platformLabel(l.platform)}「{l.title}」发出后播放远低于平时</button>
            {url && <a href={url} className="ml-auto shrink-0 text-[13px] text-brand">在平台打开 ↗</a>}
          </div>
        );
      })}

      <section>
        <h2 className={H2}>账号数据 <small className={SUB}>近 7 天 · 每次检测时更新</small></h2>
        <div className="grid gap-[14px]" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))" }}>
          {detail.plan.accounts.map((a) => <AccountCard key={a.accountId} platform={a.platform} nickname={a.nickname} stats={detail.stats[a.platform]} />)}
          {detail.best.length > 0 && (
            <div className="rounded-[14px] border bg-background p-[16px]">
              <b className="text-[14px]">最近最好的 3 条</b>
              <ul className="mt-[10px] flex flex-col gap-[10px]">
                {detail.best.map((b) => (
                  <li key={b.platform + b.title} className="flex items-center gap-[8px] text-[13px]">
                    <PlatformBadge platform={b.platform} /><span className="min-w-0 flex-1 truncate">{b.title}</span><b className="tabular-nums">{b.views.toLocaleString()}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      <section>
        <h2 className={H2}>今天 <small className={SUB}>{today.slice(5)} · {todays.length} 条</small></h2>
        <Direction text={detail.direction.text} planAt={detail.plan.planAt} />
        {todays.length === 0
          ? <div className="py-[32px] text-center text-[14px] text-muted-foreground">今天没有排期</div>
          : (
            <div className="grid grid-cols-4 gap-[14px]">
              {todays.map((i) => (
                <TodayCard key={i.id} item={i} cover={media[i.id]?.cover} autoPublish={detail.autoPublish} onOpen={() => onOpen(i.id)}
                  onRetry={(p) => act(() => client.retry(name, i.id, p))} onRedo={() => act(() => client.redo(name, i.id))} />
              ))}
            </div>
          )}
      </section>

      <section>
        <h2 className={H2}>接下来 <small className={SUB}>明天起 5 天</small>
          <button type="button" className="ml-auto text-[13px] font-normal text-brand hover:underline" onClick={onSchedule}>看完整排期 →</button>
        </h2>
        <DayColumns days={next} items={upcoming} autoPublish={detail.autoPublish} media={media} planAt={detail.plan.planAt} onOpen={onOpen} />
      </section>
    </div>
  );
}

function AccountCard({ platform, nickname, stats }: { platform: string; nickname: string; stats?: PlatformStats }) {
  const color = platformColor(platform);
  const views = stats?.views7d ?? [];
  const top = Math.max(1, ...views);
  const now = new Date();
  const label = (k: number) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (views.length - 1 - k))).slice(5);
  const short = (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(1)}万` : v.toLocaleString());
  const total = views.reduce((a, b) => a + b, 0);
  return (
    <div className="rounded-[14px] border bg-background p-[16px]">
      <div className="flex items-center gap-[10px]">
        <span className="grid size-[30px] place-items-center rounded-[8px] text-[13px] font-bold text-white" style={{ background: color }}>{platformLabel(platform)[0]}</span>
        <b className="text-[14px]">{platformLabel(platform)} · {nickname}</b>
      </div>
      {!stats ? <div className="py-[24px] text-center text-[13px] text-muted-foreground">还没有数据（发出去后下一次检测会有）</div> : (
        <>
          <div className="my-[14px] grid grid-cols-3">
            <Kpi label="近 7 天播放" value={total >= 10000 ? (total / 10000).toFixed(1) : total.toLocaleString()} unit={total >= 10000 ? "万" : ""} />
            <Kpi label="30 天中位" value={stats.median30d.toLocaleString()} />
            <Kpi label="7 天收藏率" value={(stats.collectRate7d * 100).toFixed(1)} unit="%" />
          </div>
          <div className="flex h-[96px] items-end gap-[6px]">
            {views.map((v, k) => (
              <div key={k} className="flex h-full flex-1 flex-col items-center justify-end gap-[3px]">
                <em className="text-[10px] not-italic text-muted-foreground tabular-nums">{short(v)}</em>
                <i className="block w-full rounded-t-[3px]" style={{ height: `${Math.max(4, (v / top) * 100)}%`, background: color }} />
                <small className="text-[10px] text-muted-foreground tabular-nums">{label(k)}</small>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <small className="block text-[12px] text-muted-foreground">{label}</small>
      <b className="text-[22px] font-semibold tabular-nums">{value}</b>{unit && <i className="ml-[2px] text-[13px] not-italic text-muted-foreground">{unit}</i>}
    </div>
  );
}

/** 今天的方向：默认一行，点开看全文 */
function Direction({ text, planAt }: { text: string; planAt: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return <div className="mb-[14px] rounded-[10px] bg-soft px-[14px] py-[10px] text-[13px] text-muted-foreground">运营 AI 还没写今天的方向（每天 {planAt} 排第二天）</div>;
  return (
    <button type="button" onClick={() => setOpen(!open)} className="mb-[14px] block w-full rounded-[10px] bg-soft px-[14px] py-[10px] text-left text-[13px]">
      <b className="mr-[6px]">今天的方向</b>
      {open
        ? <span className="mt-[6px] block whitespace-pre-line leading-[1.7]">{text}</span>
        : <span className="text-muted-foreground">{text.split("\n")[0]} <span className="text-brand">展开</span></span>}
    </button>
  );
}

function TodayCard({ item, cover, autoPublish, onOpen, onRetry, onRedo }: {
  item: OpsItem; cover?: string; autoPublish: boolean; onOpen: () => void; onRetry: (platform: string) => void; onRedo: () => void;
}) {
  const action = nextAction(item, autoPublish);
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === "Enter" && onOpen()}
      className="flex cursor-pointer flex-col overflow-hidden rounded-[14px] border bg-background transition-shadow hover:shadow-lg">
      <Cover item={item} src={cover} className="aspect-[3/4] max-h-[250px] w-full" />
      <div className="flex flex-1 flex-col px-[14px] pb-[14px] pt-[12px]">
        <div className="flex items-center justify-between text-[14px]"><b className="tabular-nums">{timeOf(item.postAt)}</b><StatusChip item={item} autoPublish={autoPublish} /></div>
        <div className="mb-[8px] mt-[6px] line-clamp-2 text-[15px] font-semibold leading-[1.4]">{item.title || item.topic}</div>
        <div className="mt-auto flex flex-wrap gap-[6px]">
          {Object.keys(item.copy).map((p) => <PlatformBadge key={p} platform={p} />)}
          {item.category && <span className="rounded-full bg-soft px-[7px] text-[11px] leading-[20px] text-muted-foreground">{item.category}</span>}
        </div>
        {action !== "none" && (
          <div className="mt-[10px] flex gap-[6px]" onClick={(e) => e.stopPropagation()}>
            {action === "confirm" && <Button className={BTN + " flex-1"} onClick={onOpen}>确认发布</Button>}
            {action === "redo" && <Button variant="outline" className={BTN + " flex-1"} onClick={onRedo}>重做</Button>}
            {action === "retry" && retryable(item).map((p) => <Button key={p} variant="outline" className={BTN + " flex-1"} onClick={() => onRetry(p)}>重发{platformLabel(p)}</Button>)}
          </div>
        )}
      </div>
    </div>
  );
}
