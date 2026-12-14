/** 已发 tab：发出去的每一条，各平台发没发成、几点发的、链接；疑似限流的标出来，没发成的能重发 */
import { Button } from "@/components/ui/button";
import { platformLabel } from "../creation/rules";
import * as client from "./client";
import { postedItems, retryable, timeOf } from "./board";
import { Cover, PlatformBadge, useMedia } from "./parts";
import type { TopicDetail } from "./types";

export function Published({ detail, onOpen, act }: { detail: TopicDetail; onOpen: (id: string) => void; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const items = postedItems(detail.items);
  const media = useMedia(items);
  const limited = new Set(detail.limits.map((l) => `${l.itemId}|${l.platform}`));
  if (items.length === 0) return <div className="py-[48px] text-center text-[14px] text-muted-foreground">还没有发出去的</div>;
  return (
    <div className="flex flex-col overflow-hidden rounded-[14px] border">
      {items.map((i) => (
        <div key={i.id} role="button" tabIndex={0} onClick={() => onOpen(i.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(i.id)}
          className="flex cursor-pointer items-center gap-[14px] border-t px-[16px] py-[12px] first:border-t-0 hover:bg-soft">
          <Cover item={i} src={media[i.id]?.cover} className="h-[74px] w-[56px] shrink-0 rounded-[8px] text-[10px]" />
          <div className="min-w-0 flex-1">
            <b className="block truncate text-[14px]">{i.title || i.topic}</b>
            <small className="mt-[3px] block text-[12px] text-muted-foreground tabular-nums">{i.postAt.slice(5, 10)}{i.category ? ` · ${i.category}` : ""}</small>
          </div>
          <div className="flex w-[300px] shrink-0 flex-col gap-[6px]" onClick={(e) => e.stopPropagation()}>
            {Object.entries(i.posts).map(([p, post]) => (
              <div key={p} className="flex items-center gap-[8px] text-[12px]">
                <PlatformBadge platform={p} />
                {post.status === "posted"
                  ? <span className="inline-flex items-center gap-[5px] text-muted-foreground"><i className="size-[7px] rounded-full bg-ok" />已发 {timeOf(post.due)}</span>
                  : <span className="inline-flex items-center gap-[5px] text-bad"><i className="size-[7px] rounded-full bg-bad" />{post.status === "unclear" ? "结果不明" : "没发成"}</span>}
                {limited.has(`${i.id}|${p}`) && <span className="rounded-full bg-fill-bad px-[7px] text-[11px] text-bad">疑似限流</span>}
                <span className="ml-auto" />
                {post.url && <a href={post.url} className="text-brand">打开 ↗</a>}
                {retryable(i).includes(p) && (
                  <Button variant="outline" className="h-[24px] px-[8px] text-[12px]" onClick={() => void act(() => client.retry(detail.plan.name, i.id, p))}>重发{platformLabel(p)}</Button>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
