/**
 * 创作的项目列表（照 CreationHomeView / CreationProjectRow）：有进行中一轮的排前，其余按最近活动，
 * 搜索框下面按标签分 tab（全占说、儿童英语对话…，运营选题给自己做的项目打的），按 今天 / 昨天 / 更早 分组；每行封面（按图片比例）、标题、在做什么或最后一句、时间，发过的平台在下面各一个小标签。
 * 连不上 amux 时顶上显示地址和「重试」。
 * 「＋ 新项目」在右边的工具栏。
 */
import { useState } from "react";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNow } from "../api";
import type { SocketStatus } from "../amuxSocket";
import { mediaUrl, type AmuxConfig } from "./client";
import { OTHER_TAB, dayGroup, inTab, platformColor, platformLabel, previewAfterTitle, projectPreview, projectTabs, relativeTime, seconds, stageText, versionTitle } from "./rules";
import type { CreationProject } from "./types";

/** 没封面时按项目名取一个固定的渐变（CreationTheme.placeholder） */
const PALETTES = [
  ["#7d5cff", "#ff5ea3"], ["#1f87e6", "#26c7d9"], ["#f5521f", "#ffb300"], ["#42a147", "#bfc933"], ["#8f24ab", "#384aab"],
];

export function placeholderGradient(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) & 0x7fffffff;
  const [a, b] = PALETTES[h % PALETTES.length];
  return `linear-gradient(135deg, ${a}, ${b})`;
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
        {url && <img src={url} alt="" className="max-w-[min(92vw,1400px)] max-h-[86vh] object-contain rounded-[12px] shadow-[0_20px_60px_rgba(0,0,0,0.35)]" />}
      </DialogContent>
    </Dialog>
  );
}

const TAB_KEY = "creation.tab";

function subtitle(p: CreationProject) {
  if (p.run) return <><span className="inline-block size-[7px] rounded-full bg-brand mr-[5px] align-[1px]" />{stageText(p.run.stage, "正在理解你的要求")}</>;
  const said = p.lastMessage ? previewAfterTitle(p.title, projectPreview(p.lastMessage)) : "";
  if (said) return said;
  if (p.latest) return [versionTitle(p.latest.version), seconds(p.latest.duration)].filter((s) => s !== "").join(" · ");
  return "还没有版本";
}

export function ProjectList({ projects, selected, onSelect, config, connection, error, onRetry }: {
  projects: CreationProject[]; selected: string | null; onSelect: (name: string) => void;
  config: AmuxConfig | null; connection: SocketStatus; error: string | null; onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState(() => localStorage.getItem(TAB_KEY) ?? "");
  const now = useNow(60_000);
  const q = query.trim().toLowerCase();
  const tabs = projectTabs(projects);
  // 记住的标签已经没有项目了就回到全部
  const current = tabs.some((t) => t.id === tab) ? tab : "";
  const shown = projects.filter((p) => inTab(p, current) && (!q || p.title.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)));
  const pick = (id: string) => {
    setTab(id);
    localStorage.setItem(TAB_KEY, id);
  };

  return (
    <aside className="w-[260px] flex-none bg-side border-r-[0.5px] border-line flex flex-col min-h-0 pt-[14px] [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
      {connection === "offline" && (
        <Alert variant="destructive" className="mx-2.5 mb-2 w-auto">
          <AlertDescription className="wrap-anywhere">连不上 amux{config ? `（${config.httpBase}）` : ""}</AlertDescription>
          <AlertAction><Button variant="outline" size="xs" onClick={onRetry}>重试</Button></AlertAction>
        </Alert>
      )}
      <Input className="mx-3 mb-1 w-auto" placeholder="搜索项目" value={query} onChange={(e) => setQuery(e.target.value)} />
      {tabs.length > 0 && (
        <div className="mx-3 mt-[6px] mb-[2px] flex flex-wrap gap-[4px]">
          {tabs.map((t) => (
            <button key={t.id} className={cn("h-[24px] px-[9px] rounded-full text-[12px] font-normal min-h-0", t.id === current ? "bg-brand text-white" : "bg-soft text-fg-muted hover:text-text")} onClick={() => pick(t.id)}>
              {t.label}<span className="ml-[4px] opacity-70">{t.count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-[10px] pb-[10px]">
        {shown.map((p, i) => {
          // 进行中的排在最前，不管日期都算「今天」
          const group = p.run ? "今天" : dayGroup(p.updatedAt, new Date(now));
          const before = i === 0 ? null : shown[i - 1].run ? "今天" : dayGroup(shown[i - 1].updatedAt, new Date(now));
          return [
            group !== before && <div key={`g:${group}:${i}`} className="text-fg-muted text-[12px] font-normal pt-[14px] px-[8px] pb-[4px]">{group}</div>,
          <button key={p.name} className={cn("flex items-center gap-[10px] w-full bg-transparent py-[6px] px-[8px] rounded-[8px] text-left text-[13px] font-normal min-h-0", p.name === selected && "bg-select")} onClick={() => onSelect(p.name)}>
            <Thumb className="h-[48px] aspect-[var(--ratio,3/4)] max-w-[64px] min-w-[28px] rounded-[5px] flex-none overflow-hidden bg-soft shadow-[0_0_0_0.5px_var(--line)]" name={p.name} url={config && p.latest?.cover ? mediaUrl(config, p.name, p.latest.cover) : undefined} />
            <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
              <div className="font-medium truncate">{p.title || p.name}</div>
              <div className="text-fg-muted text-[12px] truncate">{subtitle(p)}</div>
              {!!p.published?.length && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {p.published.map((pl) => (
                    <Badge key={pl} variant="outline" className="h-4 px-1.5 text-[10px] font-medium"
                      style={{ color: platformColor(pl), borderColor: platformColor(pl) }}>{platformLabel(pl)}</Badge>
                  ))}
                </div>
              )}
            </div>
            <span className="self-start text-faint text-[11px] flex-none pt-[2px]">{relativeTime(p.updatedAt, new Date(now))}</span>
          </button>,
          ];
        })}
        {projects.length > 0 && shown.length === 0 && <div className="text-fg-muted text-[12px] py-[12px] px-[8px]">{current === OTHER_TAB ? "没有未分类的项目" : "没有匹配的项目"}</div>}
        {projects.length === 0 && <div className="text-fg-muted text-[12px] py-[12px] px-[8px]">{error ?? (connection === "connecting" ? "正在连接 amux…" : "还没有项目")}</div>}
      </div>
    </aside>
  );
}
