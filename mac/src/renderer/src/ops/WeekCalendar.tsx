/** 排期日历：每天一列，每条一张带封面的小卡（时间、状态、标题），等你确认的直接带「确认发布」；没排的日子留一个虚线框 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { localDate, nextAction, timeOf, weekDays } from "./board";
import { Cover, StatusChip, useMedia, type ItemMedia } from "./parts";
import type { OpsItem } from "./types";

type Day = { date: string; weekday: string };

export function DayColumns({ days, items, autoPublish, media, planAt, onOpen }: {
  days: Day[]; items: OpsItem[]; autoPublish: boolean; media: Record<string, ItemMedia>; planAt: string; onOpen: (id: string) => void;
}) {
  const today = localDate(new Date());
  return (
    <div className="grid gap-[10px]" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
      {days.map(({ date: d, weekday }) => {
        const on = items.filter((i) => (i.postAt || i.date).slice(0, 10) === d).sort((a, b) => a.postAt.localeCompare(b.postAt));
        return (
          <div key={d} className="flex min-w-0 flex-col gap-[8px]">
            <div className={cn("mx-auto rounded-full px-[10px] py-[3px] text-center text-[13px] tabular-nums", d === today ? "bg-fill-info font-semibold text-brand" : "text-muted-foreground")}>
              {weekday} {d.slice(5)}
            </div>
            {on.length === 0 && (
              <div className="rounded-[10px] border border-dashed px-[6px] py-[18px] text-center text-[13px] text-muted-foreground">
                还没排{d > today && <div className="mt-[2px] text-[11px]">运营 AI 每天 {planAt} 排第二天</div>}
              </div>
            )}
            {on.map((i) => (
              <div key={i.id} role="button" tabIndex={0} onClick={() => onOpen(i.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(i.id)}
                className="cursor-pointer overflow-hidden rounded-[10px] border bg-background transition-shadow hover:shadow-md">
                <Cover item={i} src={media[i.id]?.cover} className="aspect-[4/3] w-full" />
                <div className="px-[9px] pb-[10px] pt-[8px]">
                  <div className="flex items-center justify-between gap-[6px]">
                    <b className="text-[12px] tabular-nums">{timeOf(i.postAt)}</b>
                    <StatusChip item={i} autoPublish={autoPublish} className="text-[11px]" />
                  </div>
                  <div className="mt-[4px] line-clamp-2 text-[13px] leading-[1.4]">{i.title || i.topic}</div>
                  {nextAction(i, autoPublish) === "confirm" && (
                    <Button className="mt-[8px] h-[28px] w-full text-[12px]" onClick={(e) => { e.stopPropagation(); onOpen(i.id); }}>确认发布</Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** 排期 tab：一周 7 天（从昨天起），可以往前往后翻 */
export function WeekCalendar({ items, autoPublish, planAt, onOpen }: { items: OpsItem[]; autoPublish: boolean; planAt: string; onOpen: (id: string) => void }) {
  const [page, setPage] = useState(0);
  const days = weekDays(new Date(), page);
  const shown = items.filter((i) => { const d = (i.postAt || i.date).slice(0, 10); return d >= days[0].date && d <= days[6].date; });
  const media = useMedia(shown);
  return (
    <div className="flex flex-col gap-[14px]">
      <div className="flex items-center gap-[8px]">
        <span className="text-[13px] text-muted-foreground">点一条看详情、确认、重做</span>
        <div className="flex-1" />
        <Button variant="outline" className="h-[30px] w-[32px] p-0 text-[14px]" onClick={() => setPage(page - 1)}>‹</Button>
        <span className="min-w-[110px] text-center text-[13px] tabular-nums">{days[0].date.slice(5)} – {days[6].date.slice(5)}</span>
        <Button variant="outline" className="h-[30px] w-[32px] p-0 text-[14px]" onClick={() => setPage(page + 1)}>›</Button>
        <Button variant="outline" className="h-[30px] px-[10px] text-[13px]" disabled={page === 0} onClick={() => setPage(0)}>本周</Button>
      </div>
      <DayColumns days={days} items={shown} autoPublish={autoPublish} media={media} planAt={planAt} onOpen={onOpen} />
    </div>
  );
}
