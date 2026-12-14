/**
 * 右栏的「详情」页：舞台上那一版改了什么（「继续改 / 满意」）、分段颜色的意思、这一版的发布记录、图片和文案文件。
 * 播放器和换版本在舞台上（Stage）。
 */
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Changes } from "./Cards";
import { useState } from "react";
import { ImagePreview, Thumb } from "./ProjectList";
import { PublicationList } from "./Publish";
import { segmentColor } from "./Stage";
import { seconds, versionTitle } from "./rules";
import type { CreationProject, CreationProjectDetail, CreationRun, CreationVersion } from "./types";

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const BODY = "flex-1 overflow-y-auto p-[14px] flex flex-col gap-[16px]";
const GROUP = "flex flex-col gap-[8px]";
const GROUP_TITLE = "flex items-baseline gap-[8px] flex-wrap";

export function Details({ project, detail, runs, current, media, onContinue, onSatisfied }: {
  project: CreationProject; detail: CreationProjectDetail | undefined; runs: CreationRun[];
  /** 舞台上的那一版 */
  current: CreationVersion | undefined;
  media: (path: string) => string | undefined;
  onContinue: () => void; onSatisfied: (version: string) => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  if (!detail) return <div className={`${BODY} text-muted-foreground text-xs`}>加载中…</div>;
  if (!current) return <div className={`${BODY} text-muted-foreground text-xs`}>还没有版本</div>;
  const isFinal = current.final || project.finalVersion === current.version;
  // 改动清单取做出这一版的那一轮；电脑上做的版本 builtElsewhere 已把 note 当成改动
  const changes = runs.find((r) => r.version === current.version)?.changes ?? (current.note ? [current.note] : []);
  const publications = detail.publications.filter((p) => p.version === current.version);
  // 视频项目的图片（封面等）放这里；图片项目的图片已经在舞台上
  const images = project.kind === "image" ? [] : current.images;

  return (
    <div className={BODY}>
      <ImagePreview url={preview} onClose={() => setPreview(null)} />
      <section className={GROUP}>
        <div className={GROUP_TITLE}>
          <b>{versionTitle(current.version)}</b>
          <span className="text-muted-foreground text-xs">{[seconds(current.duration), current.created].filter((s) => s !== "").join(" · ")}</span>
          {isFinal && <Badge variant="secondary" className="bg-success/15 text-success">已定稿</Badge>}
        </div>
        {changes.length > 0 ? <Changes changes={changes} /> : <div className="text-muted-foreground text-xs">没有记下改动</div>}
        {!isFinal && (
          <div className="flex gap-[8px] *:flex-1">
            <Button variant="outline" onClick={onContinue}>继续改</Button>
            <Button onClick={() => onSatisfied(current.version)}>满意</Button>
          </div>
        )}
      </section>
      {current.segments.length > 0 && (
        <div className="flex gap-[12px] text-muted-foreground text-xs">
          {(["changed", "new", "same"] as const).map((c) => (
            <span key={c} className="inline-flex items-center gap-[4px]"><i className="w-[8px] h-[8px] rounded-sm" style={{ background: segmentColor(c) }} />{{ changed: "本版改动", new: "新增", same: "未变" }[c]}</span>
          ))}
        </div>
      )}
      {publications.length > 0 && (
        <section className={GROUP}>
          <div className={GROUP_TITLE}><b>发布</b></div>
          <PublicationList publications={publications} />
        </section>
      )}
      {images.length > 0 && (
        <section className={GROUP}>
          <div className={GROUP_TITLE}><b>图片</b></div>
          <div className="grid grid-cols-[1fr_1fr] gap-[6px] items-start">
            {images.map((path) => <Thumb key={path} className="w-full aspect-[var(--ratio,3/4)] rounded-lg overflow-hidden bg-muted shadow-[0_0_0_0.5px_var(--border)]" name={path} url={media(path)} onPreview={setPreview} />)}
          </div>
        </section>
      )}
      {current.docs.length > 0 && (
        <section className={GROUP}>
          <div className={GROUP_TITLE}><b>文案</b></div>
          {current.docs.map((path) => <div key={path} className="font-mono text-xs text-muted-foreground">{fileName(path)}</div>)}
        </section>
      )}
    </div>
  );
}
