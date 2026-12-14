/** 点开一条：左边封面和视频，右边为什么选、各平台标题和文案（确认前能改，按平台切换）、做视频的说明；
 * 底下固定一排：重做 / 换个题 / 确认发布 / 保存文案。标题和按钮不动，只有中间滚 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { platformLabel, titleRange } from "../creation/rules";
import * as client from "./client";
import { canRedo, canSwap, localDate, nextAction, retryable, statusLabel, timeOf, versionLine } from "./board";
import { BTN, Cover, StatusChip, type ItemMedia } from "./parts";
import { copyPlatforms } from "./settings";
import type { OpsItem, PlatformCopy, Topic } from "./types";

export function ItemDialog({ topic, item, media, autoPublish, onClose, act }: {
  topic: Topic; item: OpsItem; media?: ItemMedia; autoPublish: boolean; onClose: () => void; act: (f: () => Promise<unknown>) => Promise<void>;
}) {
  // 选题现在的每个平台都给一份，新加的平台是空的等你填
  const copyOf = () => Object.fromEntries(copyPlatforms(item, topic).map((p) => [p, item.copy[p] ?? { title: "", desc: "" }]));
  const [copy, setCopy] = useState<Record<string, PlatformCopy>>(copyOf);
  const [tab, setTab] = useState(() => Object.keys(copyOf())[0] ?? "");
  const [why, setWhy] = useState("");
  const [redoWhy, setRedoWhy] = useState("");
  const [more, setMore] = useState<"redo" | "swap" | null>(null);
  // 别处（运营 AI、手机）改了文案也跟着换
  useEffect(() => setCopy(copyOf()), [item.id, item.status, JSON.stringify(item.copy), topic.accounts.map((a) => a.platform).join()]);
  const version = versionLine(item);
  const editable = ["planned", "generating", "review", "failed"].includes(item.status);
  const action = nextAction(item, autoPublish);
  const bad = Object.entries(copy).filter(([p, c]) => {
    const n = [...c.title.trim()].length;
    const r = titleRange(p);
    return n < r.min || n > r.max;
  }).map(([p]) => p);
  const set = (p: string, k: keyof PlatformCopy, v: string) => setCopy((all) => ({ ...all, [p]: { ...all[p], [k]: v } }));
  const c = copy[tab];
  const post = item.posts[tab];
  const range = titleRange(tab);
  const n = c ? [...c.title.trim()].length : 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[min(720px,calc(100vh-48px))] w-[880px] max-w-[calc(100%-48px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[880px]">
        <div className="shrink-0 border-b px-[22px] py-[18px] pr-[48px]">
          <DialogTitle className="text-[18px] font-semibold leading-[1.4]">{item.title || item.topic}</DialogTitle>
          <DialogDescription className="mt-[4px] flex items-center gap-[6px] text-[13px] text-muted-foreground">
            <StatusChip item={item} autoPublish={autoPublish} className="text-[13px]" /> · {item.postAt.slice(5, 10)} {timeOf(item.postAt)} 发{item.category ? ` · ${item.category}` : ""}
          </DialogDescription>
        </div>

        <div className="flex min-h-0 flex-1 gap-[22px] overflow-y-auto overscroll-contain px-[22px] py-[18px]">
          <div className="flex w-[250px] shrink-0 flex-col gap-[10px]">
            {media?.video
              ? <video src={media.video} poster={media.cover} controls className="aspect-[3/4] w-full rounded-[12px] bg-black object-contain" />
              : <Cover item={item} src={media?.cover} className="aspect-[3/4] w-full rounded-[12px]" />}
            {version && <div className="text-[12px] text-muted-foreground">{version}</div>}
            {item.project && <div className="truncate text-[12px] text-muted-foreground">创作项目 {item.project}</div>}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-[14px]">
            {item.titleWhy && <Field label="为什么选这个">{item.titleWhy}</Field>}
            {item.error && <Field label="出了什么问题"><span className="text-destructive">{item.error}</span></Field>}
            <div className="flex flex-wrap gap-[6px]">
              {Object.keys(copy).map((p) => (
                <button key={p} type="button" onClick={() => setTab(p)}
                  className={cn("rounded-[8px] px-[12px] py-[5px] text-[13px]", p === tab ? "bg-foreground text-background" : "bg-soft text-muted-foreground hover:text-foreground", bad.includes(p) && p !== tab && "text-bad")}>
                  {platformLabel(p)}{item.posts[p] ? ` · ${statusLabel({ ...item, status: item.posts[p].status }, autoPublish)}` : ""}
                </button>
              ))}
            </div>
            {c && (
              <div className="flex flex-col gap-[10px]">
                <div>
                  <div className="mb-[5px] text-[12px] font-semibold text-muted-foreground">标题</div>
                  <Input className="h-[36px] px-[10px] text-[14px] md:text-[14px]" value={c.title} disabled={!editable} onChange={(e) => set(tab, "title", e.target.value)} />
                  <div className={cn("mt-[3px] text-right text-[11px] tabular-nums", bad.includes(tab) ? "text-bad" : "text-muted-foreground")}>
                    {n}/{range.max}{n < range.min ? ` · 至少 ${range.min} 个字` : ""}
                  </div>
                </div>
                <div>
                  <div className="mb-[5px] text-[12px] font-semibold text-muted-foreground">文案</div>
                  <Textarea className="px-[10px] py-[8px] text-[14px] leading-[1.6] md:text-[14px]" value={c.desc} disabled={!editable} rows={6} onChange={(e) => set(tab, "desc", e.target.value)} />
                </div>
                {post && post.status === "posted" && (
                  <div className="text-[13px] text-muted-foreground">
                    已发 {post.due.slice(5, 16).replace("T", " ")} · {post.nickname}
                    {post.url && <a className="ml-[8px] text-brand" href={post.url} target="_blank" rel="noreferrer">打开 ↗</a>}
                  </div>
                )}
                {post?.error && <div className="text-[13px] text-destructive">{post.error}</div>}
                {retryable(item).includes(tab) && (
                  <Button variant="outline" className={BTN + " self-start"} onClick={() => act(() => client.retry(topic.name, item.id, tab))}>重发{platformLabel(tab)}</Button>
                )}
              </div>
            )}
            {item.brief && (
              <details className="text-[13px]">
                <summary className="cursor-pointer text-[12px] font-semibold text-muted-foreground">给做视频的说明</summary>
                <div className="mt-[6px] whitespace-pre-wrap leading-[1.65]">{item.brief}</div>
              </details>
            )}
          </div>
        </div>

        {more === "redo" && (
          <div className="flex shrink-0 gap-[8px] border-t px-[22px] py-[12px]">
            <Input autoFocus className="h-[34px] px-[10px] text-[14px] md:text-[14px]" placeholder="重做的原因：哪里不满意、要怎么改（会加进给做视频的说明）" value={redoWhy} onChange={(e) => setRedoWhy(e.target.value)} />
            <Button className={BTN} onClick={() => act(async () => { await client.redo(topic.name, item.id, redoWhy); setRedoWhy(""); setMore(null); })}>提交重做</Button>
          </div>
        )}
        {more === "swap" && (
          <div className="flex shrink-0 gap-[8px] border-t px-[22px] py-[12px]">
            <Input autoFocus className="h-[34px] px-[10px] text-[14px] md:text-[14px]" placeholder="换个题：为什么（可不填）" value={why} onChange={(e) => setWhy(e.target.value)} />
            <Button className={BTN} onClick={() => act(() => client.swap(topic.name, item.id, why))}>换个题</Button>
          </div>
        )}

        <div className="flex shrink-0 flex-wrap items-center gap-[8px] border-t px-[22px] py-[14px]">
          {canRedo(item) && <Button variant="outline" className={BTN} onClick={() => setMore(more === "redo" ? null : "redo")}>重做视频</Button>}
          {canSwap(item, localDate(new Date())) && <Button variant="outline" className={BTN} onClick={() => setMore(more === "swap" ? null : "swap")}>换个题</Button>}
          <div className="flex-1" />
          {action === "confirm" && (
            <>
              <span className="text-[12px] text-muted-foreground">
                {bad.length ? `${bad.map(platformLabel).join("、")}的标题字数不对，改好再确认` : `确认后 ${item.postAt.slice(5, 10)} ${timeOf(item.postAt)} 自动发到 ${Object.keys(copy).map(platformLabel).join("、")}`}
              </span>
              <Button className={BTN} disabled={bad.length > 0} onClick={() => act(async () => { await client.confirm(topic.name, item.id, item.latestVersion ?? "", copy); onClose(); })}>确认发布</Button>
            </>
          )}
          {editable && item.status !== "review" && (
            <Button variant="outline" className={BTN} onClick={() => act(() => client.setCopy(topic.name, item.id, copy))}>保存文案</Button>
          )}
          {action !== "confirm" && !editable && <Button variant="outline" className={BTN} onClick={onClose}>关闭</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="text-[13px] leading-[1.65]">
      <div className="mb-[4px] text-[12px] font-semibold text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap">{children}</div>
    </div>
  );
}
