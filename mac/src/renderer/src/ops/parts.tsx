/** 运营页各处共用的小块：状态点、平台标签、封面、条目的媒体（封面 + 视频） */
import { useEffect, useState } from "react";
import { PlatformMark } from "../components";
import { cn } from "@/lib/utils";
import { amuxConfig, mediaUrl, project as creationProject } from "../creation/client";
import { platformLabel, versionCover } from "../creation/rules";
import { statusLabel } from "./board";
import { previewVersion } from "./review";
import type { OpsItem } from "./types";

export const BTN = "h-8 px-3 text-sm";

const DOT: Record<string, string> = {
  posted: "bg-success",
  review: "bg-warning",
  confirmed: "bg-primary", generating: "bg-primary", posting: "bg-primary",
  failed: "bg-destructive", unclear: "bg-destructive",
};
const TEXT: Record<string, string> = { review: "text-warning", failed: "text-destructive", unclear: "text-destructive" };

/** 「● 等你确认」：点的颜色是状态；自动发布开着时等确认的不标黄 */
export function StatusChip({ item, autoPublish, className }: { item: OpsItem; autoPublish: boolean; className?: string }) {
  const quiet = item.status === "review" && autoPublish;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-[5px] text-xs text-muted-foreground", !quiet && TEXT[item.status], className)}>
      <i className={cn("inline-block size-[7px] shrink-0 rounded-full", DOT[item.status] ?? "border border-dashed border-muted-foreground")} />
      <span className="truncate">{statusLabel(item, autoPublish)}</span>
    </span>
  );
}

export function PlatformBadge({ platform, children }: { platform: string; children?: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1 text-xs"><PlatformMark platform={platform} size={16} />{children ?? platformLabel(platform)}</span>;
}

/** 封面；还没有就用标题垫着 */
export function Cover({ item, src, className }: { item: OpsItem; src?: string; className?: string }) {
  const [failed, setFailed] = useState<string>();
  return src && failed !== src
    ? <img src={src} onError={() => setFailed(src)} alt="" className={cn("block object-cover object-top", className)} />
    : <div className={cn("flex items-center justify-center bg-muted p-[10px] text-center text-xs leading-[1.4] text-muted-foreground", className)}><span className="line-clamp-2">{item.title || item.topic}</span></div>;
}

export interface ItemMedia { cover?: string; video?: string }

/** 每条的封面和视频：项目里确认的（或最新的）那一版，每个项目版本只取一次 */
export function useMedia(items: OpsItem[]): Record<string, ItemMedia> {
  const [media, setMedia] = useState<Record<string, ItemMedia>>({});
  const keys = items.flatMap(i => i.project ? [JSON.stringify([i.project, previewVersion(i)])] : []);
  const wanted = JSON.stringify([...new Set(keys)]);
  useEffect(() => {
    let live = true;
    const keys: string[] = JSON.parse(wanted);
    if (!keys.length) return;
    void (async () => {
      const cfg = await amuxConfig().catch(() => null);
      if (!cfg || !live) return;
      const projects = new Map<string, Awaited<ReturnType<typeof creationProject>> | null>();
      for (const key of keys) {
        const [name, version]: [string, string | null] = JSON.parse(key);
        if (!projects.has(name)) projects.set(name, await creationProject(name).catch(() => null));
        if (!live) return;
        const d = projects.get(name);
        const v = version ? d?.versionList.find(x => x.version === version) : d?.versionList[0];
        const cover = versionCover(v);
        const video = v?.outputs.find(p => /\.(mp4|mov|webm)$/i.test(p));
        setMedia(all => ({ ...all, [key]: { cover: cover ? mediaUrl(cfg, name, cover) : undefined, video: video ? mediaUrl(cfg, name, video) : undefined } }));
      }
    })();
    return () => { live = false; };
  }, [wanted]);
  // 切计划时 id 可能完全相同。只返回这个项目、这个版本已经加载好的媒体。
  return Object.fromEntries(items.map(i => [i.id, media[JSON.stringify([i.project, previewVersion(i)])]]));
}
