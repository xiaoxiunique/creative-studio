/** 运营页各处共用的小块：状态点、平台标签、封面、条目的媒体（封面 + 视频） */
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { amuxConfig, mediaUrl, project as creationProject } from "../creation/client";
import { platformColor, platformLabel, versionCover } from "../creation/rules";
import { statusLabel } from "./board";
import type { OpsItem } from "./types";

/** 本 app 的 1rem 只有 13px，这里一律写死 px，免得整页显得小 */
export const BTN = "h-[32px] px-[12px] text-[13px]";
export const BADGE = "h-[20px] px-[7px] text-[11px]";

const DOT: Record<string, string> = {
  posted: "bg-ok",
  review: "bg-warn",
  confirmed: "bg-brand", generating: "bg-brand", posting: "bg-brand",
  failed: "bg-bad", unclear: "bg-bad",
};
const TEXT: Record<string, string> = { review: "text-warn", failed: "text-bad", unclear: "text-bad" };

/** 「● 等你确认」：点的颜色是状态；自动发布开着时等确认的不标黄 */
export function StatusChip({ item, autoPublish, className }: { item: OpsItem; autoPublish: boolean; className?: string }) {
  const quiet = item.status === "review" && autoPublish;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-[5px] text-[12px] text-muted-foreground", !quiet && TEXT[item.status], className)}>
      <i className={cn("inline-block size-[7px] shrink-0 rounded-full", DOT[item.status] ?? "border border-dashed border-muted-foreground")} />
      <span className="truncate">{statusLabel(item, autoPublish)}</span>
    </span>
  );
}

export function PlatformBadge({ platform, children }: { platform: string; children?: React.ReactNode }) {
  const c = platformColor(platform);
  return <Badge variant="outline" className={BADGE} style={{ borderColor: c, color: c }}>{children ?? platformLabel(platform)}</Badge>;
}

/** 封面；还没有就用标题垫着 */
export function Cover({ item, src, className }: { item: OpsItem; src?: string; className?: string }) {
  return src
    ? <img src={src} alt="" className={cn("block object-cover object-top", className)} />
    : <div className={cn("flex items-center justify-center bg-soft p-[10px] text-center text-[12px] leading-[1.4] text-muted-foreground", className)}>{item.title || item.topic}</div>;
}

export interface ItemMedia { cover?: string; video?: string }

/** 每条的封面和视频：项目里确认的（或最新的）那一版，每个项目版本只取一次 */
export function useMedia(items: OpsItem[]): Record<string, ItemMedia> {
  const [media, setMedia] = useState<Record<string, ItemMedia>>({});
  const wanted = items.filter((i) => i.project).map((i) => `${i.id}|${i.project}|${i.confirmedVersion ?? i.latestVersion ?? ""}`).join(",");
  useEffect(() => {
    let live = true;
    void (async () => {
      const cfg = await amuxConfig().catch(() => null);
      if (!cfg) return;
      const projects = new Map<string, Awaited<ReturnType<typeof creationProject>> | null>();
      for (const key of wanted.split(",").filter(Boolean)) {
        const [id, name, version] = key.split("|");
        if (!projects.has(name)) projects.set(name, await creationProject(name).catch(() => null));
        const d = projects.get(name);
        const v = d?.versionList.find((x) => x.version === version) ?? d?.versionList[0];
        const cover = versionCover(v);
        const video = v?.outputs.find((p) => /\.(mp4|mov|webm)$/i.test(p));
        if (live) setMedia((all) => ({ ...all, [id]: { cover: cover ? mediaUrl(cfg, name, cover) : undefined, video: video ? mediaUrl(cfg, name, video) : undefined } }));
      }
    })();
    return () => { live = false; };
  }, [wanted]);
  return media;
}
