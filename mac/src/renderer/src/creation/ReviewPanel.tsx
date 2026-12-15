import { CalendarClock, Check, ChevronLeft, ChevronRight, Clapperboard, Columns2, Inbox, MessageSquarePlus, PanelLeft, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { localDate, nextAction, retryable, timeOf } from "../ops/board";
import { postingAccounts } from "../ops/settings";
import { ItemDialog } from "../ops/ItemDialog";
import { PlatformBadge, useMedia } from "../ops/parts";
import { groups, isWorking, previewVersion, sameWork, type Pending, type Work } from "../ops/review";
import type { useReview } from "../ops/useReview";
import type { Creation } from "./CreationMode";
import { grabFrame } from "./frameGrab";
import { mediaUrl } from "./client";
import type { useProjectList } from "./ProjectList";
import { frameQuote, platformLabel, seconds, segmentAt, segmentQuote, versionCover, versionTitle } from "./rules";
import type { CreationQuote } from "./types";
import { useChangePlayback } from "./useChangePlayback";
import { comparisonPair, pauseForComparison } from "./comparison";
import { VersionCompare } from "./VersionCompare";

type Review = ReturnType<typeof useReview>;
type List = ReturnType<typeof useProjectList>;
type Open = (name: string, quote?: CreationQuote) => void;
const actions = { confirm: "核对发布", retry: "核对结果", redo: "重做视频" };

export function ReviewPanel({ list, creation, review, onOpen, onInspect, onToggle }: {
  list: List; creation: Creation; review: Review; onOpen: Open; onInspect: (work: Work) => void; onToggle: () => void;
}) {
  const { queue, focus, select } = list;
  const index = queue.indexOf(focus);
  const move = (step: number) => select(queue[(index + step + queue.length) % queue.length]?.key);
  const name = focus?.item.project;
  const canOpen = name && list.byName.has(name);
  const filtered = list.current || list.query.trim();
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <header className="h-16 shrink-0 flex items-center gap-2 px-4 border-b text-sm [-webkit-app-region:drag] [&>button]:[-webkit-app-region:no-drag]">
        <Button variant="ghost" size="icon" aria-label="切换项目列表" onClick={onToggle}><PanelLeft /></Button>
        <span className="text-muted-foreground shrink-0">待我处理</span>
        {focus && <>
          <ChevronRight size={14} className="text-muted-foreground" />
          <span className="font-medium truncate">{focus.plan.product || focus.plan.name}</span>
          <span className="flex-1" />
          {canOpen && <Button size="sm" variant="ghost" onClick={() => onOpen(name)}><Clapperboard />打开创作项目</Button>}
          <Button size="icon-sm" variant="ghost" title="上一条（K）" aria-label="上一条" disabled={queue.length < 2} onClick={() => move(-1)}><ChevronLeft /></Button>
          <span className="tabular-nums text-muted-foreground">{index + 1} / {queue.length}</span>
          <Button size="icon-sm" variant="ghost" title="下一条（J）" aria-label="下一条" disabled={queue.length < 2} onClick={() => move(1)}><ChevronRight /></Button>
        </>}
      </header>
      {focus ? <ReviewItem key={focus.key} work={focus} creation={creation} onOpen={onOpen} onInspect={onInspect} reload={review.reload}
        outdated={!!review.error || creation.connection !== "live"} />
        : <div className="m-auto flex flex-col items-center gap-3 text-muted-foreground">
          <Inbox size={32} />
          {creation.connection === "offline" ? "连不上拍板服务" : review.error ? "待办加载失败" : !review.loaded ? "正在读取待办…" : filtered ? "没有匹配的待办" : "暂时没有需要你处理的作品"}
          {creation.connection === "offline" ? <Button variant="outline" onClick={creation.retry}>重新连接</Button>
            : review.error ? <Button variant="outline" onClick={review.reload}>重试</Button>
            : <Button variant="outline" onClick={() => list.change(filtered ? "pending" : "all")}>{filtered ? "清空筛选" : "返回全部项目"}</Button>}
        </div>}
    </section>
  );
}

function ReviewItem({ work, creation, onOpen, onInspect, reload, outdated }: {
  work: Pending; creation: Creation; onOpen: Open; onInspect: (work: Work) => void; reload: Review["reload"]; outdated: boolean;
}) {
  const { item, plan, action } = work;
  const name = item.project ?? "";
  const project = creation.projects.find(p => p.name === name);
  const target = previewVersion(item);
  const [selected, setSelected] = useState(target);
  const [compareAt, setCompareAt] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [grabbing, setGrabbing] = useState(false);
  const [playing, setPlaying] = useState<string>();
  const [unavailable, setUnavailable] = useState<string>();
  const player = useRef<HTMLVideoElement>(null);
  const detail = creation.detail(name);
  const versions = detail?.versionList ?? [];
  const current = versions.find(v => v.version === selected);
  const pair = current && comparisonPair(versions, current);
  const media = (path: string) => creation.config ? mediaUrl(creation.config, name, path) : undefined;
  const output = current?.outputs[0];
  const src = output && media(output);
  const cover = versionCover(current);
  const { changes, enabled, toggle } = useChangePlayback(player, current, src);
  const dirty = selected !== target || (action === "confirm" && !!detail && versions[0]?.version !== target);
  const blocked = action === "confirm" && (!current || !src || unavailable === src || dirty || (project && isWorking(project)));
  const date = item.postAt.slice(0, 10) || item.date;
  const platforms = action === "retry" ? retryable(item) : postingAccounts(plan).map(a => a.platform);
  const retry = () => {
    if (creation.connection === "offline") return creation.retry();
    setAttempt(n => n + 1);
    setUnavailable(undefined);
    void reload();
  };
  useEffect(() => {
    if (!name) return;
    let live = true;
    setFailed(false);
    void creation.loadDetail(name).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [name, target, attempt, creation.loadDetail]);
  const jump = (at: number) => {
    if (!player.current) return;
    player.current.currentTime = at;
    void player.current.play().catch(() => {});
  };
  const quote = async () => {
    const video = player.current;
    if (!video || !current || !output || !src) return onOpen(name);
    video.pause();
    const at = video.currentTime;
    setGrabbing(true);
    const image = await grabFrame(src, at);
    setGrabbing(false);
    // 截图期间用户可能已经切到别的项目或版本。
    if (video === player.current) onOpen(name, { ...frameQuote(current.version, output, at), image });
  };
  return <>
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto max-w-[1000px] px-[clamp(24px,4vw,64px)] py-6 flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <h2 className="min-w-0 text-2xl font-semibold leading-snug wrap-anywhere">{item.title || item.topic}</h2>
          {!!current && versions.length > 1 && <select aria-label="查看版本" value={selected ?? ""} className="cursor-pointer rounded-md bg-muted px-2 h-7 text-xs"
            onChange={e => setSelected(e.target.value)}>
            {versions.map(v => <option key={v.version} value={v.version}>{versionTitle(v.version)}</option>)}
          </select>}
          <span className="flex-1" />
          {pair && <Button variant="outline" size="sm" onClick={() => setCompareAt(pauseForComparison(player.current))}><Columns2 />版本对比</Button>}
        </div>
        {current && pair && compareAt != null && <VersionCompare versions={versions} pair={pair} source={current} at={compareAt} media={media} outputIndex={0} onClose={() => setCompareAt(undefined)} />}
        {action !== "confirm" && <div className="rounded-xl bg-muted p-5 flex flex-col gap-2">
          <b>{groups[action]}</b>
          {item.error && <p className="text-sm text-destructive wrap-anywhere">{item.error}</p>}
          {action === "retry" && <>
            {platforms.map(p => <p key={p} className="text-sm wrap-anywhere">{platformLabel(p)} · {item.posts[p].nickname} · {item.posts[p].status === "unclear" ? "结果不明" : "发布失败"} {item.posts[p].error}</p>)}
            <p className="text-muted-foreground text-xs">请先核对平台上的发布记录，再决定是否重发。</p>
          </>}
          {action === "redo" && <p className="text-muted-foreground text-sm whitespace-pre-wrap">{item.brief || "可以补充修改要求，重新制作这条视频。"}</p>}
        </div>}
        {src && unavailable !== src ? (
          <video ref={player} key={src} src={src} poster={cover ? media(cover) : undefined} controls playsInline preload="metadata"
            className="w-full max-h-[min(54vh,580px)] min-h-48 rounded-xl bg-command object-contain shadow-sm"
            onLoadedMetadata={() => setPlaying(undefined)}
            onTimeUpdate={e => setPlaying(segmentAt(changes, e.currentTarget.currentTime)?.id)}
            onError={() => setUnavailable(src)} />
        ) : action === "confirm" && (
          <div className="grid place-items-center min-h-48 rounded-xl bg-muted text-muted-foreground">
            {name && !failed && !detail ? "正在读取成片…" : <div className="flex flex-col items-center gap-3">这版成片暂时不可用<Button variant="outline" size="sm" onClick={retry}>重试</Button></div>}
          </div>
        )}
        {current && src && changes.length > 0 ? (
          <section className="space-y-2">
            <div className="flex items-center gap-2 mb-3">
              <h3 className="font-semibold text-base">本版改动</h3>
              <span className="text-muted-foreground text-xs">{changes.length} 处 · 共 {seconds(changes.reduce((sum, s) => sum + s.dur, 0))}</span>
              <label className="ml-auto flex items-center gap-3 cursor-pointer text-sm">只看改动<Switch checked={enabled} onCheckedChange={toggle} aria-label="只看改动" /></label>
            </div>
            {changes.map(s => (
              <div className="flex items-center gap-4 text-sm" key={s.id}>
                <button className={cn("rounded-md px-2.5 py-1.5 inline-flex items-center gap-1 tabular-nums text-xs",
                  playing === s.id ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-select")}
                  aria-current={playing === s.id ? "true" : undefined} onClick={() => jump(s.t0)}>
                  <Play size={12} />{seconds(s.t0) || "0:00"} – {seconds(s.t0 + s.dur)}
                </button>
                <span className="truncate">第 {current.segments.indexOf(s) + 1} 段 · {s.change === "new" ? "新增" : "改动"}</span>
                {project && <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label={"引用第 " + (current.segments.indexOf(s) + 1) + " 段提修改"}
                  onClick={() => onOpen(name, segmentQuote(current.version, s))}><MessageSquarePlus /></Button>}
              </div>
            ))}
          </section>
        ) : null}
        {current?.note && <p className="whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">{current.note}</p>}
      </div>
    </div>
    <footer className="shrink-0 border-t bg-background px-6 py-3">
      <div className="flex flex-wrap items-center gap-3 mx-auto max-w-[960px]">
        <span className="flex items-center gap-2 text-sm"><CalendarClock size={16} />{date === localDate(new Date()) ? "今天" : date.slice(5)} {timeOf(item.postAt) || plan.postAt}</span>
        {platforms.map(p => <PlatformBadge key={p} platform={p} />)}
        <span className="flex-1" />
        {outdated ? <Button size="sm" variant="outline" onClick={retry}>刷新待办</Button>
          : dirty && target ? <Button size="sm" variant="outline" onClick={() => { setSelected(target); retry(); }}>查看最新成片</Button>
          : project && action === "confirm" && <Button variant="outline" onClick={quote} disabled={grabbing}><MessageSquarePlus />{grabbing ? "正在截取画面…" : "提修改"}</Button>}
        <Button disabled={outdated || blocked || failed && action === "confirm"} onClick={() => { player.current?.pause(); onInspect(work); }}>
          {action === "redo" ? <RotateCcw /> : <Check />}{actions[action]}
        </Button>
      </div>
    </footer>
  </>;
}

/** 创作页和运营页共用同一个按平台编辑文案、重发和重做的弹窗。 */
export function ReviewDialog({ work, onClose, reload, creation }: {
  work: Work; onClose: () => void; reload: Review["reload"]; creation: Creation;
}) {
  const { plan, item } = work;
  const media = useMedia([item]);
  const [error, setError] = useState("");
  const act = async (change: () => Promise<unknown>) => {
    const next = await reload();
    if (!sameWork(work, next?.byKey.get(work.key))) {
      setError(next ? "排期或作品有更新，请重新核对后再操作" : "无法读取最新排期，请重试");
      return;
    }
    setError("");
    try {
      await change();
      onClose();
    } catch {
      // ItemDialog 在当前表单里保留输入并显示错误。
    }
    await Promise.all([reload(), item.project && creation.loadDetail(item.project).catch(() => {})]);
  };
  return <ItemDialog reviewError={error} topic={plan} item={item} media={media[item.id]} autoPublish={plan.autoPublish}
    startRedo={nextAction(item, plan.autoPublish) === "redo"} onClose={onClose} act={act} />;
}
