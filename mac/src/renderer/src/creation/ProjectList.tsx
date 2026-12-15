import { CircleDashed, FolderOpen, Inbox, Plus, Search, X } from "lucide-react";
/**
 * 创作的项目列表（照 CreationHomeView / CreationProjectRow）：有进行中一轮的排前，其余按最近活动，
 * 搜索框下面按标签分 tab（全占说、儿童英语对话…，运营选题给自己做的项目打的），按 今天 / 昨天 / 更早 分组；每行封面（按图片比例）、标题、在做什么或最后一句、时间，发过的平台在下面各一个小标签。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { PlatformMark } from "../components";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNow } from "../api";
import type { SocketStatus } from "../amuxSocket";
import { mediaUrl, type AmuxConfig } from "./client";
import { coverPreviewRect } from './coverPreview';
import { OTHER_TAB, dayGroup, previewAfterTitle, projectPreview, relativeTime, seconds, stageText, versionTitle } from "./rules";
import type { CreationProject } from "./types";
import { statusLabel, timeOf } from "../ops/board";
import { filterProjects, groups, previewVersion, type Pending, type Scope } from "../ops/review";
import type { useReview } from "../ops/useReview";

export function placeholderGradient(_name: string): string {
  return "linear-gradient(145deg, var(--fill), var(--fill-strong))";
}

/**
 * 项目文件当缩略图，加载不了就用项目的渐变。图片加载后量出宽高比放进 `--ratio`，
 * 外框按它定尺寸（样式里 `aspect-ratio: var(--ratio, 3 / 4)`），横图竖图都整张显示；没加载出来前按 3:4。
 * 给了 `onPreview` 就是可点的：点了看大图。
 */
export function Thumb({ url, name, className, onPreview }: { url?: string; name: string; className: string; onPreview?: (url: string) => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const shown = url && failed !== url;
  // 量出比例后底色换成样式里的浅灰（整张图放不满的边上露出来）；之前是项目的渐变
  const style = (ratio ? { "--ratio": ratio } : { background: placeholderGradient(name) }) as React.CSSProperties;
  const img = shown && (
    <img src={url} alt="" className="w-full h-full object-contain block" onError={() => setFailed(url)}
      onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (w && h) setRatio(w / h); }} />
  );
  if (onPreview && shown) {
    return <button className={cn(className, "block p-0 cursor-zoom-in [transition:filter_0.12s,transform_0.12s] hover:brightness-[0.94] active:[transform:scale(0.99)]")} style={style} title="点击查看大图" onClick={() => onPreview(url)}>{img}</button>;
  }
  return <div className={className} style={style}>{img}</div>;
}

/** 看大图：整张图按原比例放在窗口里，点外面或 Esc 关掉 */
export function ImagePreview({ url, onClose }: { url: string | null; onClose: () => void }) {
  return (
    <Dialog open={!!url} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="justify-center [&>[data-slot=dialog-close]:not(:hover)]:text-white w-auto max-w-none gap-0 bg-transparent p-0 shadow-none ring-0 sm:max-w-none [-webkit-app-region:no-drag]">
        <DialogTitle className="sr-only">查看大图</DialogTitle>
        {url && <img src={url} alt="" className="max-w-[min(92vw,1400px)] max-h-[86vh] object-contain rounded-xl shadow-[0_20px_60px_rgba(0,0,0,0.35)]" />}
      </DialogContent>
    </Dialog>
  );
}

const TAB_KEY = "creation.tab";

/** 整个列表共用一个计时器和一张大图，悬停时不重画几百个项目。 */
function ProjectRows({ children }: { children: ReactNode }) {
  const timer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<{ src: string; rect: ReturnType<typeof coverPreviewRect> } | null>(null);
  const dismiss = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setPreview(null);
  }, []);

  useEffect(() => {
    window.addEventListener('blur', dismiss);
    window.addEventListener('resize', dismiss);
    window.addEventListener('keydown', dismiss);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('keydown', dismiss);
    };
  }, [dismiss]);

  const hover = (event: MouseEvent<HTMLDivElement>) => {
    const row = event.target instanceof Element ? event.target.closest('button') : null;
    // 从缩略图移到同一行的文字，不重新计时。
    if (event.relatedTarget instanceof Node && row?.contains(event.relatedTarget)) return;
    dismiss();
    if (!row || event.buttons) return;
    const pending = window.setTimeout(async () => {
      const image = row.querySelector('img');
      if (!image) return;
      // 封面慢于 1 秒时等它加载，但不能让过期的预览重新弹出。
      if (!image.complete) await image.decode().catch(() => {});
      if (timer.current !== pending || !row.matches(':hover') || !image.naturalWidth || !image.naturalHeight) return;
      const rect = coverPreviewRect(row.getBoundingClientRect(), image.naturalWidth / image.naturalHeight, window.innerHeight);
      setPreview({ src: image.currentSrc, rect });
    }, 1000);
    timer.current = pending;
  };

  return (
    <div className="flex-1 overflow-y-auto px-[10px] pb-[10px]" onMouseOver={hover}
      onMouseLeave={dismiss} onMouseDown={dismiss} onScroll={dismiss}>
      {children}
      {preview && <img src={preview.src} alt="" style={preview.rect} onError={dismiss}
        className="fixed z-50 pointer-events-none rounded-xl bg-card shadow-xl ring-1 ring-border motion-safe:animate-in fade-in duration-150" />}
    </div>
  );
}

function subtitle(p: CreationProject) {
  if (p.run) return <><span className="inline-block size-[7px] rounded-full bg-primary mr-[5px] align-[1px]" />{stageText(p.run.stage, "正在理解你的要求")}</>;
  const said = p.lastMessage ? previewAfterTitle(p.title, projectPreview(p.lastMessage)) : "";
  if (said) return said;
  if (p.latest) return [versionTitle(p.latest.version), seconds(p.latest.duration)].filter((s) => s !== "").join(" · ");
  return "还没有版本";
}

const scopes = [
  { id: "all", label: "全部项目", Icon: FolderOpen },
  { id: "pending", label: "待我处理", Icon: Inbox },
  { id: "working", label: "制作中", Icon: CircleDashed },
] as const;

export function useProjectList(projects: CreationProject[], pending: Pending[]) {
  const [scope, setScope] = useState<Scope>("all");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState(() => localStorage.getItem(TAB_KEY) ?? "");
  const [key, select] = useState<string>();
  const filtered = useMemo(() => filterProjects(projects, pending, scope, tab, query), [projects, pending, scope, tab, query]);
  const focus = filtered.queue.find(p => p.key === key) ?? filtered.queue[0];
  function pick(id: string) {
    setTab(id);
    if (scope === "all") localStorage.setItem(TAB_KEY, id);
  }
  function change(next: Scope) {
    setScope(next);
    setQuery("");
    setTab("");
    if (next === "all") localStorage.removeItem(TAB_KEY);
  }
  return { ...filtered, scope, query, setQuery, change, pick, focus, select };
}

export function ProjectList({ collapsed, onNew, selected, onSelect, config, connection, error, onRetry, list, review }: {
  collapsed: boolean; onNew: () => void;
  selected: string | null; onSelect: (name: string) => void;
  config: AmuxConfig | null; connection: SocketStatus; error: string | null; onRetry: () => void;
  list: ReturnType<typeof useProjectList>; review: ReturnType<typeof useReview>;
}) {
  const now = useNow(60_000);
  const { query, setQuery, scope, tabs, current, pick, shown, counts } = list;

  return (
    <aside style={collapsed ? { display: "none" } : undefined} className="w-[clamp(246px,20vw,284px)] flex-none bg-side border-r-[0.5px] border-border flex flex-col min-h-0 pt-[14px] [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
      <div className="flex items-center justify-between px-4 mb-3">
        <h3 className="text-base">创作项目</h3>
        <Button size="sm" onClick={onNew}><Plus />新项目</Button>
      </div>
      {error && connection !== "offline" && (
        <div className="mx-3 mb-2 flex items-center justify-between text-destructive">项目加载失败
          <Button variant="outline" size="xs" onClick={onRetry}>重试</Button>
        </div>
      )}
      <div className="relative mx-3 mb-2">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="px-8 bg-muted border-transparent" placeholder="搜索项目" aria-label="搜索项目"
          value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setQuery(""); }} />
        {query && <button aria-label="清空搜索" className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setQuery("")}><X size={14} /></button>}
      </div>
      <div role="group" aria-label="项目范围" className="mx-2 border-b pb-2 mb-1">
        {scopes.map(({ id, label, Icon }) => (
          <button key={id} aria-pressed={scope === id} onClick={() => list.change(id)}
            className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm hover:bg-select", scope === id && "bg-select font-medium")}>
            <Icon size={16} className="text-muted-foreground" />{label}
            <span className={cn("ml-auto rounded-full px-1.5 text-xs tabular-nums text-muted-foreground",
              id === "pending" && counts.pending > 0 && "bg-fill-warning text-warning font-semibold")}>
              {id === "pending" && !review.loaded ? "—" : counts[id]}
            </span>
          </button>
        ))}
        {review.error && connection !== "offline" &&
          <div className="flex items-center justify-between px-2 py-1 text-xs text-destructive" title={review.error}>
            待办未能更新<Button variant="ghost" size="xs" onClick={review.reload}>重试</Button>
          </div>}
      </div>
      {tabs.length > 0 && (
        <div role="group" aria-label="按项目标签筛选" className="mx-3 mt-[6px] mb-[2px] flex flex-wrap max-h-[30%] overflow-y-auto gap-1 pb-1">
          {tabs.map((t) => (
            <button key={t.id} aria-pressed={t.id === current} className={cn("min-h-6 max-w-full wrap-anywhere px-[9px] rounded-full text-xs font-normal", t.id === current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground")} onClick={() => pick(t.id)}>
              {t.id === "" ? "全部标签" : t.label}{t.id && <span className="ml-[4px] opacity-70">{t.count}</span>}
            </button>
          ))}
        </div>
      )}
      <ProjectRows key={scope}>
        {scope === "pending" ? list.queue.map((work, i) => {
          const { key, plan, item, action } = work;
          const p = list.byName.get(item.project ?? "");
          const v = previewVersion(item);
          return [
            list.queue[i - 1]?.action !== action && <div key={"group:" + action} className="text-xs text-muted-foreground pt-3.5 px-2 pb-1">
              {groups[action]} · {list.queue.filter(w => w.action === action).length}
            </div>,
            <button key={key} aria-pressed={list.focus?.key === key} onClick={() => list.select(key)}
              className={cn("flex items-center gap-2.5 w-full p-2 rounded-lg text-left hover:bg-select", list.focus?.key === key && "bg-select")}>
              <Thumb className="h-12 w-10 shrink-0 rounded-md overflow-hidden bg-muted [&>img]:object-cover" name={key}
                url={config && p?.latest?.cover ? mediaUrl(config, p.name, p.latest.cover) : undefined} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.title || item.topic || p?.title}</span>
                <span className="block truncate text-xs text-muted-foreground mt-1">{plan.product || plan.name}{v && " · " + versionTitle(v)}</span>
              </span>
              <span className="self-start text-caption text-muted-foreground tabular-nums">{timeOf(item.postAt) || plan.postAt}</span>
            </button>,
          ];
        }) : shown.map((p, i) => {
          const work = review.byProject.get(p.name);
          // 进行中的排在最前，不管日期都算「今天」
          const group = p.run ? "今天" : dayGroup(p.updatedAt, new Date(now));
          const before = i === 0 ? null : shown[i - 1].run ? "今天" : dayGroup(shown[i - 1].updatedAt, new Date(now));
          return [
            group !== before && <div key={`g:${group}:${i}`} className="text-muted-foreground text-xs font-normal pt-[14px] px-[8px] pb-[4px]">{group}</div>,
          <button key={p.name} className={cn("flex items-center gap-[10px] w-full bg-transparent py-[6px] px-[8px] rounded-lg text-left text-sm font-normal min-h-0", p.name === selected && "bg-select")} onClick={() => onSelect(p.name)}>
            <Thumb className="h-[48px] aspect-[var(--ratio,3/4)] max-w-[64px] min-w-[28px] rounded-sm flex-none overflow-hidden bg-muted shadow-[0_0_0_0.5px_var(--border)]" name={p.name} url={config && p.latest?.cover ? mediaUrl(config, p.name, p.latest.cover) : undefined} />
            <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
              <div className="font-medium truncate">{p.title || "未命名项目"}</div>
              <div className={cn("text-muted-foreground text-xs truncate", work && !p.run && (work.item.status === "failed" || work.item.status === "unclear") && "text-destructive",
                work?.item.status === "review" && !work.plan.autoPublish && !p.run && "text-warning")}>
                {work && !p.run ? statusLabel(work.item, work.plan.autoPublish) : subtitle(p)}
              </div>
              {!!p.published?.length && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {p.published.map((pl) => (
                    <PlatformMark key={pl} platform={pl} size={16} standalone />
                  ))}
                </div>
              )}
            </div>
            <span className="self-start text-faint text-caption flex-none pt-[2px]">{relativeTime(p.updatedAt, new Date(now))}</span>
          </button>,
          ];
        })}
        {scope === "working" && !counts.working && (
          <div className="flex flex-col items-start gap-2 p-2 text-muted-foreground text-xs">
            暂时没有制作中的项目
            <Button variant="outline" size="sm" onClick={() => list.change("all")}>查看全部项目</Button>
          </div>
        )}
        {counts[scope] > 0 && (scope === "pending" ? !list.queue.length : !shown.length) && <div className="text-muted-foreground text-xs py-[12px] px-[8px]">{current === OTHER_TAB ? "没有未分类的项目" : "没有匹配的项目"}</div>}
        {!error && connection !== "offline" && scope === "all" && !counts.all && <div className="text-muted-foreground text-xs py-[12px] px-[8px]">{connection === "connecting" ? "正在连接拍板…" : "还没有项目"}</div>}
      </ProjectRows>
    </aside>
  );
}
