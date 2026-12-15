import { ArrowUpRight, ExternalLink } from 'lucide-react';
import { OpsLibrary } from "./Library";
import { PlatformMark } from "../components";
import { ConfirmAction } from "../components/ConfirmAction";
/** 点开一条：左边封面和视频，右边为什么选、各平台标题和文案（确认前能改，按平台切换）、做视频的说明；
 * 底下固定一排：重做 / 换个题 / 确认发布 / 保存文案。标题和按钮不动，只有中间滚 */
import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { platformLabel, titleRange } from "../creation/rules";
import * as client from "./client";
import { canRedo, canSwap, localDate, nextAction, retryable, statusLabel, timeOf, versionLine } from "./board";
import { BTN, Cover, StatusChip, type ItemMedia } from "./parts";
import { reviewTarget } from "./review";
import { copyPlatforms, postingAccounts } from "./settings";
import type { OpsItem, PlatformCopy, Topic } from "./types";

export function ItemDialog({ startRedo, topic, item, media, autoPublish, onClose, act, reviewError }: {
  reviewError?: string;
  startRedo: boolean; topic: Topic; item: OpsItem; media?: ItemMedia; autoPublish: boolean; onClose: () => void; act: (f: () => Promise<unknown>) => Promise<void>;
}) {
  // 选题现在的每个平台都给一份，新加的平台是空的等你填
  const copyOf = () => Object.fromEntries(copyPlatforms(item, topic).map((p) => [p, item.copy[p] ?? { title: "", desc: "" }]));
  // 文案编辑期间别处出了新版，也只允许确认打开时看到的那一版。
  const [reviewed] = useState(item.latestVersion);
  const accounts = postingAccounts(topic);
  const targets = reviewTarget(topic, item);
  const [reviewedTargets] = useState(targets);
  const mismatch = !reviewed || reviewed !== item.latestVersion ? "版本已变化，请关闭后重新查看成片"
    : reviewedTargets !== targets ? "发布账号或排期已变化，请关闭后重新核对"
    : !accounts.length ? "请先在运营中选择发布账号" : "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (change: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await act(async () => {
        try { return await change(); }
        catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          throw e;
        }
      });
    } finally {
      setBusy(false);
    }
  };
  const [copy, setCopy] = useState<Record<string, PlatformCopy>>(copyOf);
  const [tab, setTab] = useState(() => retryable(item)[0] ?? Object.keys(copyOf())[0] ?? "");
  const [why, setWhy] = useState("");
  const reason = useRef<HTMLInputElement>(null);
  const [redoWhy, setRedoWhy] = useState("");
  const [more, setMore] = useState<"redo" | "swap" | null>(startRedo && canRedo(item) ? "redo" : null);
  // 别处（运营 AI、手机）改了文案也跟着换
  useEffect(() => setCopy(copyOf()), [item.id, item.status, JSON.stringify(item.copy), accounts.map((a) => a.platform).join()]);
  const { projects, openProject } = useContext(OpsLibrary);
  const project = projects.find(p => p.name === item.project);
  const version = versionLine(item);
  const editable = ["planned", "generating", "review", "failed"].includes(item.status);
  const action = nextAction(item, autoPublish);
  const bad = Object.entries(copy).filter(([p, c]) => {
    const n = [...c.title.trim()].length;
    const r = titleRange(p);
    return n < r.min || n > r.max;
  }).map(([p]) => p);
  const set = (p: string, k: keyof PlatformCopy, v: string) => setCopy((all) => ({ ...all, [p]: { ...all[p], [k]: v } }));
  useEffect(() => {
    if (!copy[tab]) setTab(Object.keys(copy)[0] ?? "");
  }, [copy, tab]);
  const c = copy[tab];
  const post = item.posts[tab];
  const range = titleRange(tab);
  const n = c ? [...c.title.trim()].length : 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-busy={busy} onOpenAutoFocus={event => {
        if (startRedo && reason.current) {
          event.preventDefault();
          reason.current.focus();
        }
      }} className="flex max-h-[min(720px,calc(100vh-48px))] w-[880px] max-w-[calc(100%-48px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[880px]">
        <div className="shrink-0 border-b px-6 py-[18px] pr-[48px]">
          <DialogTitle className="text-xl font-semibold leading-[1.4]">{item.title || item.topic}</DialogTitle>
          <DialogDescription className="mt-[4px] flex items-center gap-[6px] text-sm text-muted-foreground">
            <StatusChip item={item} autoPublish={autoPublish} className="text-sm" /> · {(item.postAt || item.date).slice(5, 10)} {timeOf(item.postAt) || topic.postAt} 发{item.category ? ` · ${item.category}` : ""}
          </DialogDescription>
        </div>

        {(error || reviewError) && <div role="alert" className="bg-fill-destructive px-6 py-2 text-destructive wrap-anywhere">{error || reviewError}</div>}
        <div className="flex min-h-0 flex-1 gap-[22px] overflow-y-auto overscroll-contain px-6 py-[18px]">
          <div className="flex w-[250px] shrink-0 flex-col gap-[10px]">
            {media?.video
              ? <video src={media.video} poster={media.cover} controls className="aspect-[3/4] w-full rounded-xl bg-black object-contain" />
              : <Cover item={item} src={media?.cover} className="aspect-[3/4] w-full rounded-xl" />}
            {version && <div className="text-xs text-muted-foreground">{version}</div>}
            {project && (
              <button className="flex items-center gap-2 text-xs hover:underline" onClick={() => { onClose(); openProject(project.name); }}>
                <ExternalLink size={16} /><span className="shrink-0">在创作里打开</span>
                <span className="truncate text-muted-foreground">{project.title}</span>
              </button>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {item.titleWhy && <Field label="为什么选这个">{item.titleWhy}</Field>}
            {item.error && <Field label="出了什么问题"><details className="text-destructive wrap-anywhere"><summary>详情</summary>{item.error}</details></Field>}
            <div className="flex flex-wrap gap-[6px]">
              {Object.keys(copy).map((p) => (
                <button key={p} type="button" onClick={() => setTab(p)}
                  aria-pressed={p === tab}
                  className={cn("inline-flex items-center gap-1.5 rounded-lg px-[12px] py-[5px] text-sm", p === tab ? "bg-foreground text-background" : "bg-muted text-muted-foreground hover:text-foreground", bad.includes(p) && p !== tab && "text-destructive")}>
                  <PlatformMark platform={p} />
                  {platformLabel(p)}{item.posts[p] ? ` · ${statusLabel({ ...item, status: item.posts[p].status }, autoPublish)}` : ""}
                </button>
              ))}
            </div>
            {c && (
              <div className="flex flex-col gap-[10px]">
                <div>
                  <div className="mb-[5px] text-xs font-semibold text-muted-foreground">标题</div>
                  <Input className="h-[36px] px-[10px] text-sm md:text-sm" value={c.title} disabled={!editable} onChange={(e) => set(tab, "title", e.target.value)} />
                  <div className={cn("mt-[3px] text-right text-caption tabular-nums", bad.includes(tab) ? "text-destructive" : "text-muted-foreground")}>
                    {n}/{range.max}{n < range.min ? ` · 至少 ${range.min} 个字` : ""}
                  </div>
                </div>
                <div>
                  <div className="mb-[5px] text-xs font-semibold text-muted-foreground">文案</div>
                  <Textarea className="px-[10px] py-[8px] text-sm leading-[1.6] md:text-sm" value={c.desc} disabled={!editable} rows={6} onChange={(e) => set(tab, "desc", e.target.value)} />
                </div>
                {post && post.status === "posted" && (
                  <div className="text-sm text-muted-foreground">
                    已发 {post.due.slice(5, 16).replace("T", " ")} · {post.nickname}
                    {post.url && <a className="ml-[8px] text-primary" href={post.url} target="_blank" rel="noreferrer">打开 <ArrowUpRight size={14} className="inline" /></a>}
                  </div>
                )}
                {post?.error && <details className="text-destructive wrap-anywhere"><summary>发布失败 · 详情</summary>{post.error}</details>}
                {retryable(item).includes(tab) && (
                  <ConfirmAction title={`重新发布到${platformLabel(tab)}？`} description={`${post?.nickname ?? ""} · ${item.title || item.topic}`} action="确认重发"
                    onConfirm={() => submit(() => client.retry(topic.name, item.id, tab))}>
                    <Button variant="outline" className={BTN + " self-start"}>重发{platformLabel(tab)}</Button>
                  </ConfirmAction>
                )}
              </div>
            )}
            {item.brief && (
              <details className="text-sm">
                <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">给做视频的说明</summary>
                <div className="mt-[6px] whitespace-pre-wrap leading-[1.65]">{item.brief}</div>
              </details>
            )}
          </div>
        </div>

        {more === "redo" && canRedo(item) && (
          <div className="flex shrink-0 gap-[8px] border-t px-6 py-[12px]">
            <Input autoFocus className="h-[34px] px-[10px] text-sm md:text-sm" ref={reason} placeholder="重做的原因：哪里不满意、要怎么改（会加进给做视频的说明）" value={redoWhy} onChange={(e) => setRedoWhy(e.target.value)} />
            <Button className={BTN} disabled={busy} onClick={() => submit(async () => { await client.redo(topic.name, item.id, redoWhy); setRedoWhy(""); setMore(null); })}>提交重做</Button>
          </div>
        )}
        {more === "swap" && canSwap(item, localDate(new Date())) && (
          <div className="flex shrink-0 gap-[8px] border-t px-6 py-[12px]">
            <Input autoFocus className="h-[34px] px-[10px] text-sm md:text-sm" placeholder="换个题：为什么（可不填）" value={why} onChange={(e) => setWhy(e.target.value)} />
            <ConfirmAction danger title="换掉这个选题？" description={`换掉后「${item.title || item.topic}」不再发。`} action="换个题"
              onConfirm={() => submit(async () => { await client.swap(topic.name, item.id, why); onClose(); })}>
              <Button variant="destructive" className={BTN}>换个题</Button>
            </ConfirmAction>
          </div>
        )}

        <div className="flex shrink-0 flex-wrap items-center gap-[8px] border-t px-6 py-[14px]">
          {canRedo(item) && <Button variant="outline" className={BTN} onClick={() => setMore(more === "redo" ? null : "redo")}>重做视频</Button>}
          {canSwap(item, localDate(new Date())) && <Button variant="outline" className={BTN} onClick={() => setMore(more === "swap" ? null : "swap")}>换个题</Button>}
          <div className="flex-1" />
          {action === "confirm" && (
            <>
              <span className="text-xs text-muted-foreground">
                {mismatch || (bad.length ? `${bad.map(platformLabel).join("、")}的标题字数不对，改好再确认` : `确认后 ${(item.postAt || item.date).slice(5, 10)} ${timeOf(item.postAt) || topic.postAt} 自动发到 ${accounts.map(a => platformLabel(a.platform) + " · " + a.nickname).join("、")}`)}
              </span>
              <Button className={BTN} disabled={busy || bad.length > 0 || !!mismatch}
                onClick={() => reviewed && submit(async () => { await client.confirm(topic.name, item.id, reviewed, copy); onClose(); })}>确认发布</Button>
            </>
          )}
          {editable && item.status !== "review" && (
            <Button variant="outline" className={BTN} disabled={busy} onClick={() => submit(() => client.setCopy(topic.name, item.id, copy))}>保存文案</Button>
          )}
          {action !== "confirm" && !editable && <Button variant="outline" className={BTN} onClick={onClose}>关闭</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="text-sm leading-[1.65]">
      <div className="mb-[4px] text-xs font-semibold text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap">{children}</div>
    </div>
  );
}
