import { ArrowUpRight } from "lucide-react";
/** 概览 tab：先看账号数据，再看今天发什么，最后是接下来几天。疑似限流放最上面 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AccountStats } from "./AccountStats";
import { platformLabel } from "../creation/rules";
import { itemsOn, localDate, nextAction, nextDays, timeOf } from "./board";
import { BTN, Cover, PlatformBadge, StatusChip, useMedia } from "./parts";
import type { OpsItem, TopicDetail } from "./types";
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

      <AccountStats key={detail.plan.name} detail={detail} today={now} refreshing={refreshing} onRefresh={onRefresh} />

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
