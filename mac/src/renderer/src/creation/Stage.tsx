import { Skeleton } from "@/components/ui/skeleton";
/**
 * 创作的舞台（中间最大的一块）：选中那一版的大播放器（暂停时 ← / → 逐帧）或图片，
 * 下面是分段条（点一段跳过去，右键引用这一段）和各版缩略图（点一张换版本）。还没有版本时显示正在做到哪。
 * 播放器下面「引用此刻」截下这一帧、「引用片段」引用播到的那一段，都放进对话输入框（照 FrameQuoteView / MaterialRef.swift）。
 * 点对话里的结果从头播，点已发引用则停在对应画面。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Check, Columns2, MapPin, Quote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { ImagePreview, Thumb } from "./ProjectList";
import { grabFrame } from "./frameGrab";
import { frameQuote, frameStep, seconds, segmentAt, segmentQuote, stageCover, stageText, versionCover, versionGapHint, versionTitle } from "./rules";
import { isActiveRun, type CreationProject, type CreationQuote, type CreationRun, type CreationSegment, type CreationVersion } from "./types";

import { SegmentBar, segmentTitle } from './SegmentBar';
import { useFrameRate } from './useFrameRate';
import { Switch } from "@/components/ui/switch";
import { useChangePlayback } from "./useChangePlayback";
import { comparisonPair, pauseForComparison } from './comparison';
import { VersionCompare } from './VersionCompare';

const AREA = "relative isolate flex-1 min-w-0 flex flex-col items-center gap-[10px] pt-[18px] px-6 pb-[14px] bg-background";
const EMPTY = "m-auto flex flex-col items-center gap-[8px]";

export interface StageSelection {
  project: string;
  version: string;
  output?: string;
  at?: number;
  play?: boolean;
}

export function Stage({ project, versions, current, runs, loaded, media, onSelectVersion, selection, onSelectOutput, onNotice, quotes, onQuote }: {
  project: CreationProject;
  /** 新的在前 */
  versions: CreationVersion[];
  current: CreationVersion | undefined;
  runs: CreationRun[];
  /** 详情拉到了没有 */
  loaded: boolean;
  media: (path: string) => string | undefined;
  onSelectVersion: (version: string) => void;
  selection?: StageSelection;
  onSelectOutput: (output: string) => void;
  onNotice: (message: string) => void;
  /** 输入框里已经引用的（分段条上描出来） */
  quotes: CreationQuote[];
  onQuote: (quote: CreationQuote) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [compareAt, setCompareAt] = useState<number>();
  const [preview, setPreview] = useState<string | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  /** 播到哪了（秒），「引用片段」按它找那一段 */
  const [time, setTime] = useState(0);
  const [grabbing, setGrabbing] = useState(false);
  const outputPath = current && (current.outputs.find(o => o === selection?.output) ?? current.outputs[0]);
  const src = outputPath ? media(outputPath) : undefined;
  const changes = useChangePlayback(player, current, src);
  const coverPath = stageCover(current, project.latest);
  const cover = coverPath ? media(coverPath) : undefined;

  // 换版本时保持选中的缩略图可见
  useEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setCompareAt(undefined);
  }, [current?.version]);
  useEffect(() => { setTime(0); }, [src]);

  // 等新成片读到时长再定位；连点时撤掉上一次的回调，避免把新画面拉回旧时间。
  useEffect(() => {
    const v = player.current;
    if (!v || !selection) return;
    if (selection.play) {
      v.currentTime = 0;
      void v.play().catch(() => {});
      return;
    }
    const at = selection.at;
    if (at == null) return;
    v.pause();
    const seekQuote = () => {
      v.currentTime = Math.min(at, v.duration);
      v.focus({ preventScroll: true });
    };
    const unavailable = () => onNotice('这条引用对应的视频已不可用');
    if (v.error) return unavailable();
    v.addEventListener('error', unavailable, { once: true });
    if (v.readyState >= HTMLMediaElement.HAVE_METADATA) seekQuote();
    else v.addEventListener('loadedmetadata', seekQuote, { once: true });
    return () => {
      v.removeEventListener('loadedmetadata', seekQuote);
      v.removeEventListener('error', unavailable);
    };
  }, [selection, onNotice]);

  const seek = (at: number) => {
    const v = player.current;
    if (!v) return;
    v.currentTime = at;
    v.focus();
  };

  /** 停在这一帧，截下来连同时间一起引用；截不到也照样引用 */
  const quoteMoment = async () => {
    const v = player.current;
    if (!v || !current || !outputPath || !src) return;
    v.pause();
    const at = v.currentTime;
    setGrabbing(true);
    const image = await grabFrame(src, at);
    setGrabbing(false);
    onQuote({ ...frameQuote(current.version, outputPath, at), image });
  };

  // 详情和视频分两步到达。同一成片沿用封面节点，换源则一起重置首帧状态和帧率。
  const playerKey = src ?? (!loaded && project.latest?.output ? media(project.latest.output) : undefined);
  const video = <BigPlayer key={playerKey} src={src} cover={cover} videoRef={player} onTime={setTime} />;
  if (!loaded) return (
    <section className={cn(AREA, 'motion-reduce:**:animate-none')} aria-busy="true">
      {project.kind === 'video' && project.latest ? <>
        <div key="media" className="flex-1 min-h-0 w-full">{video}</div>
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-2 w-full max-w-[520px]" />
        <Skeleton className="h-4 w-36" />
        <div className="w-full border-t pt-2"><Skeleton className="h-7 w-16" /></div>
        <Skeleton className="h-20 w-28" />
      </> : <>
        <Skeleton className="h-[70%] aspect-[3/4] max-w-full rounded-xl" />
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-16 w-full" />
      </>}
    </section>
  );
  if (!current) {
    const run = runs.findLast((r) => isActiveRun(r.status));
    return (
      <section className={AREA}>
        <div className={EMPTY}>
          {run ? <><Spinner className="size-3 text-muted-foreground" /><b>正在做第一版</b><span className="text-muted-foreground">{stageText(run.stage, "正在理解你的要求")}</span></> : <span className="text-muted-foreground">还没有版本，在右边说说想做什么</span>}
        </div>
      </section>
    );
  }

  const previous = versions[versions.indexOf(current) + 1];
  const pair = comparisonPair(versions, current);
  const gapHint = versionGapHint(versions);
  const compareLabel = pair && current === pair.right
    ? (gapHint ? `和${versionTitle(pair.left.version)}对比` : '和上一版对比')
    : pair ? `和${versionTitle(pair.right.version)}对比` : undefined;
  const segment = segmentAt(current.segments, time);
  return (
    <section className={AREA}>
      <ImagePreview url={preview} onClose={() => setPreview(null)} />
      {current.outputs.length > 1 && (
        <div className="flex-none">
          <ToggleGroup type="single" variant="outline" size="sm" value={outputPath} onValueChange={(o) => o && onSelectOutput(o)}>
            {current.outputs.map((o, index) => (
              <ToggleGroupItem key={o} value={o}>成片 {index + 1}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}
      <div key="media" className="flex-1 min-h-0 w-full flex items-center justify-center">
        {src ? video
          : current.images.length > 0 ? (
            <div className={cn("h-full max-w-full items-center justify-center rounded-xl shadow-[0_6px_24px_rgba(0,0,0,0.12)]", current.images.length > 1 ? "grid grid-cols-[1fr_1fr] gap-[6px] aspect-square" : "flex")}>
              {current.images.slice(0, 4).map((path) => (
                <Thumb
                  key={path} name={path} url={media(path)} onPreview={setPreview}
                  className={cn("max-w-full shadow-[0_6px_24px_rgba(0,0,0,0.12)] bg-muted overflow-hidden min-h-0", current.images.length > 1 ? "h-auto aspect-auto rounded-lg" : "h-full aspect-[var(--ratio,3/4)] rounded-xl")}
                />
              ))}
            </div>
          ) : <div className={cn(EMPTY, "text-muted-foreground")}>这一版没有视频或图片</div>}
      </div>
      <div className="flex-none flex flex-wrap justify-center items-center gap-2 text-muted-foreground text-xs tabular-nums">
        <span>{project.kind !== "image" && seconds(current.duration)}</span>
        {src && <StageQuotes segment={segment} index={segment ? current.segments.indexOf(segment) : -1} grabbing={grabbing} onMoment={() => void quoteMoment()} onSegment={(s) => onQuote(segmentQuote(current.version, s))} />}
      </div>
      <SegmentBar version={current} onSeek={seek} quotes={quotes} onQuote={onQuote} />
      <div className="flex flex-wrap items-center gap-2 w-full border-t pt-2">
        <b className="leading-7">版本</b><span className="text-muted-foreground text-xs">{versions.length} 版</span>
        {gapHint && <span className="text-xs text-muted-foreground">{gapHint}</span>}
        <span className="flex-1" />
        {src && previous && changes.changes.length > 0 && (
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            只看改动<Switch aria-label="只看改动" checked={changes.enabled} onCheckedChange={changes.toggle} />
          </label>
        )}
        {pair && (
          <Button variant="ghost" title={compareLabel} size="sm" onClick={() => setCompareAt(pauseForComparison(player.current, selection?.at))}>
            <Columns2 />版本对比
          </Button>
        )}
      </div>
      {pair && compareAt != null && (
        <VersionCompare versions={versions} pair={pair} source={current} at={compareAt} media={media}
          outputIndex={current.outputs.indexOf(outputPath ?? '')} onClose={() => setCompareAt(undefined)} />
      )}
      {versions.length > 0 && (
        <div ref={strip} className="flex-none flex gap-[10px] overflow-x-auto max-w-full pt-[4px] px-[2px] pb-0">
          {[...versions].reverse().map((v) => {
            const cover = versionCover(v);
            return (
              <button key={v.version} aria-pressed={v.version === current.version} className={cn("flex flex-col items-center gap-[4px] bg-transparent p-0 min-h-0 shrink-0 text-caption font-normal text-muted-foreground", v.version === current.version && "text-primary font-semibold", "hover:text-foreground")} onClick={() => onSelectVersion(v.version)} title={v.note || versionTitle(v.version)}>
                <Thumb className={cn("h-[56px] aspect-[var(--ratio,3/4)] max-w-[80px] rounded-sm overflow-hidden bg-muted shadow-[0_0_0_0.5px_var(--border)] opacity-80", v.version === current.version && "opacity-100 shadow-[0_0_0_2px_var(--primary)]")} name={v.version} url={cover ? media(cover) : undefined} />
                <span className="leading-4">{versionTitle(v.version)}{v.final || project.finalVersion === v.version ? <Check className="inline" size={14} /> : null}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** 播放器下面的两个引用：这一帧，和播到的那一段（没分段或播到段外就没有） */
function StageQuotes({ segment, index, grabbing, onMoment, onSegment }: {
  segment: CreationSegment | undefined; index: number; grabbing: boolean; onMoment: () => void; onSegment: (s: CreationSegment) => void;
}) {
  return (
    <span className="inline-flex gap-[6px]">
      <Button variant="outline" size="sm" disabled={grabbing} onClick={onMoment} title="停在这一帧，截下来放进输入框，说说这里怎么改">
        <MapPin />{grabbing ? "截取中…" : "引用此刻"}
      </Button>
      {segment && (
        <Button variant="outline" size="sm" onClick={() => onSegment(segment)} title={segmentTitle(segment, index)}>
          <Quote />引用第 {index + 1} 段
        </Button>
      )}
    </span>
  );
}

/**
 * 大播放器：暂停时 ← / → 走一帧。帧率由播放时相邻两帧的媒体时间差量出来（换片子重量），
 * 没播过量不到就按 30fps。
 */
function BigPlayer({ src, cover, videoRef, onTime }: {
  src?: string; cover?: string; videoRef: RefObject<HTMLVideoElement | null>; onTime: (seconds: number) => void;
}) {
  const fps = useFrameRate(videoRef, src);
  // 首帧可见后露出视频；加载失败也交还原生控件，不让占位一直转。
  const [showVideo, setShowVideo] = useState(false);
  const [coverRatio, setCoverRatio] = useState<number>();
  const [videoRatio, setVideoRatio] = useState<number>();
  // 元数据到达前用封面的比例，避免 Chromium 先画一个 300×150 的播放器。
  const ratio = videoRatio ?? coverRatio ?? 3 / 4;

  // 捕获阶段先拦下，免得 Chromium 自带控件把方向键当成快进 / 快退
  const onKeyDownCapture = (e: KeyboardEvent) => {
    const video = videoRef.current;
    if (!video || !video.paused || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    e.stopPropagation();
    const step = frameStep(fps.current) * (e.key === "ArrowLeft" ? -1 : 1);
    video.currentTime = Math.min(Math.max(0, video.currentTime + step), Number.isFinite(video.duration) ? video.duration : Infinity);
  };

  const screen = (
    <div className="size-full [container-type:size] grid place-items-center outline-none" tabIndex={-1} onKeyDownCapture={onKeyDownCapture}>
      <div aria-busy={!showVideo}
        className={cn('relative overflow-hidden rounded-xl bg-muted shadow-lg ring-1 ring-border',
          videoRatio && 'transition-[width,height] duration-200 ease-out motion-reduce:transition-none')}
        style={{ width: `min(100cqw, 100cqh * ${ratio})`, height: `min(100cqh, 100cqw / ${ratio})` }}
      >
        {!showVideo && !coverRatio && <Skeleton className="absolute inset-0 bg-fill motion-reduce:animate-none" />}
        {cover && <img src={cover} alt="" className={cn('absolute inset-0 size-full object-contain', !coverRatio && 'opacity-0')}
          onLoad={e => setCoverRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
          onError={() => setCoverRatio(undefined)} />}
        {src && <video
          ref={videoRef} title="暂停时 ← / → 逐帧" src={src} controls playsInline preload="auto"
          className={cn('absolute inset-0 size-full object-contain bg-command transition-opacity duration-200 ease-out motion-reduce:transition-none',
            showVideo ? 'opacity-100' : 'opacity-0')}
          onLoadedMetadata={e => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth && videoHeight) setVideoRatio(videoWidth / videoHeight);
          }}
          onLoadedData={() => setShowVideo(true)}
          onError={() => setShowVideo(true)}
          onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)} onSeeked={(e) => onTime(e.currentTarget.currentTime)}
        />}
      </div>
    </div>
  );

  // 蒙版和播放器同一把 key，但放在尺寸容器外，覆盖整个舞台。连点换版也不拦截点击。
  return (
    <>
      {screen}
      <div className={cn(
        'pointer-events-none absolute inset-0 z-10 grid place-items-center bg-background/60 backdrop-blur-[10px]',
        showVideo && 'opacity-0 motion-safe:animate-[stage-reveal_360ms_ease-in-out]',
      )}>
        {!showVideo && (
          <span className="motion-safe:animate-in fade-in delay-150 fill-mode-backwards">
            <Spinner className="text-muted-foreground motion-reduce:animate-none" />
          </span>
        )}
      </div>
    </>
  );
}
