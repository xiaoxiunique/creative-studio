import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Thumb } from './ProjectList';
import { SegmentBar } from './SegmentBar';
import { compareTime, frameStep, seconds, versionCover, versionTitle } from './rules';
import type { CreationVersion } from './types';
import { useFrameRate } from './useFrameRate';

type Side = 'left' | 'right';
type Media = (path: string) => string | undefined;

export function VersionCompare({ versions, previous, current, outputIndex, media, onClose }: {
  versions: CreationVersion[];
  previous: CreationVersion;
  current: CreationVersion;
  outputIndex: number;
  media: Media;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState({ left: previous.version, right: current.version });
  const [audio, setAudio] = useState<Side>('right');
  const pane = (side: Side, fallback: CreationVersion) => {
    const version = versions.find(v => v.version === selected[side]) ?? fallback;
    const output = version.outputs[outputIndex] ?? version.outputs[0];
    const cover = versionCover(version);
    return { version, src: output ? media(output) : undefined, cover: cover ? media(cover) : undefined };
  };
  const left = pane('left', previous);
  const right = pane('right', current);

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[86vw] max-h-[96vh] overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle>版本对比</DialogTitle>
        <ComparePair key={JSON.stringify([left.src, right.src])} left={left} right={right} versions={versions}
          onSelect={(side, id) => setSelected({ ...selected, [side]: id })} audio={audio} onAudio={setAudio} />
      </DialogContent>
    </Dialog>
  );
}

interface Pane {
  version: CreationVersion;
  src?: string;
  cover?: string;
}

/** 换片时一起卸载两个播放器，避免上一组的播放状态、时长和帧率串过来。 */
function ComparePair({ left, right, versions, onSelect, audio, onAudio }: {
  left: Pane;
  right: Pane;
  versions: CreationVersion[];
  onSelect: (side: Side, version: string) => void;
  audio: Side;
  onAudio: (side: Side) => void;
}) {
  const leftRef = useRef<HTMLVideoElement>(null);
  const rightRef = useRef<HTMLVideoElement>(null);
  const leftFps = useFrameRate(leftRef, left.src);
  const rightFps = useFrameRate(rightRef, right.src);
  const [lengths, setLengths] = useState({ left: 0, right: 0 });
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  const ready = !error && (!left.src || lengths.left > 0) && (!right.src || lengths.right > 0);
  const clock = lengths.left > lengths.right ? 'left' : 'right';
  const duration = Math.max(lengths.left, lengths.right);
  const audible = left.src && right.src ? audio : left.src ? 'left' : 'right';

  useEffect(() => {
    const videos = [leftRef.current, rightRef.current];
    return () => videos.forEach(video => video?.pause());
  }, []);

  const failed = () => {
    leftRef.current?.pause();
    rightRef.current?.pause();
    setPlaying(false);
    setError(true);
  };

  // 拖动、逐帧和暂停时精确对齐，不把播放中的微小误差带到下一帧。
  const sync = (at: number, play: boolean) => {
    const time = compareTime(at, lengths.left, lengths.right);
    const advance = play && time.position < time.duration;
    const align = (video: HTMLVideoElement | null, target: number) => {
      if (!video) return;
      const run = advance && target < video.duration;
      if (!run) video.pause();
      video.playbackRate = 1;
      if (video.currentTime !== target) video.currentTime = target;
      if (run && video.paused) void video.play().catch(e => {
        if (e.name !== 'AbortError') failed();
      });
    };
    align(leftRef.current, time.left);
    align(rightRef.current, time.right);
    setPlaying(advance);
    setPosition(time.position);
  };
  // 用长片的媒体时间校准另一边。小偏差微调速度，避免频繁 seek 反而拖慢解码。
  useEffect(() => {
    const master = (clock === 'left' ? leftRef : rightRef).current;
    const peer = (clock === 'left' ? rightRef : leftRef).current;
    if (!playing || !master || !peer) return;
    const timer = setInterval(() => {
      if (master.paused || peer.seeking) return;
      if (master.currentTime >= peer.duration) {
        peer.pause();
        if (peer.currentTime !== peer.duration) peer.currentTime = peer.duration;
        return;
      }
      if (peer.ended) return;
      const drift = master.currentTime - peer.currentTime;
      if (Math.abs(drift) > 0.2) peer.currentTime = master.currentTime;
      const rate = Math.abs(drift) < 0.02 ? 1 : 1 + Math.sign(drift) * 0.06;
      if (peer.playbackRate !== rate) peer.playbackRate = rate;
    }, 80);
    return () => clearInterval(timer);
  }, [clock, playing]);

  const currentTime = () => (clock === 'left' ? leftRef : rightRef).current?.currentTime ?? position;
  const step = useEffectEvent((e: KeyboardEvent) => {
    if (!ready || !duration || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    if (e.target instanceof Element && e.target.closest('[role="listbox"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const fps = (clock === 'left' ? leftFps : rightFps).current;
    sync(currentTime() + frameStep(fps) * (e.key === 'ArrowLeft' ? -1 : 1), false);
  });
  // 换版后焦点可能回到 DialogContent，而不在这组播放器之内。
  useEffect(() => {
    window.addEventListener('keydown', step, true);
    return () => window.removeEventListener('keydown', step, true);
  }, []);

  const figure = (side: Side, { version, src, cover }: Pane) => (
    <figure className="min-w-0 flex flex-col items-center gap-2">
      {src ? (
        <video ref={side === 'left' ? leftRef : rightRef} src={src} muted={side !== audible} playsInline
          className="h-[min(60vh,calc(100vh-244px))] w-full rounded-lg bg-black object-contain"
          onLoadedMetadata={e => {
            const duration = e.currentTarget.duration;
            if (!Number.isFinite(duration) || duration <= 0) return failed();
            setLengths(old => ({ ...old, [side]: duration }));
          }}
          onTimeUpdate={e => {
            if (clock === side && !e.currentTarget.paused) setPosition(e.currentTarget.currentTime);
          }}
          onEnded={() => { if (clock === side) sync(duration, false); }}
          onError={failed} />
      ) : <Thumb className="h-[min(60vh,calc(100vh-244px))] w-full rounded-lg overflow-hidden" name={version.version} url={cover} />}
      <figcaption className="flex items-center gap-2 w-full">
        <Select value={version.version} onValueChange={id => onSelect(side, id)}>
          <SelectTrigger size="sm" aria-label={side === 'left' ? '左侧版本' : '右侧版本'}><SelectValue /></SelectTrigger>
          <SelectContent>{versions.map(v =>
            <SelectItem key={v.version} value={v.version}>{versionTitle(v.version)}</SelectItem>)}</SelectContent>
        </Select>
        <span className="truncate text-muted-foreground" title={version.note}>{version.note}</span>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{seconds(lengths[side])}</span>
      </figcaption>
      {side === 'right' && src && <SegmentBar version={version} onSeek={at => { if (ready) sync(at, playing); }} />}
    </figure>
  );

  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-4">
        {figure('left', left)}
        {figure('right', right)}
      </div>
      {error ? <p role="status">视频加载失败，请换一个版本再试</p> : (left.src || right.src) && (
        <div className="flex items-center gap-3 text-xs tabular-nums">
          <Button size="icon" disabled={!ready} aria-label={playing ? '暂停' : '播放'}
            onClick={() => sync(!playing && position >= duration ? 0 : currentTime(), !playing)}>
            {playing ? <Pause /> : <Play />}
          </Button>
          <span>{position.toFixed(2)} 秒</span>
          <input type="range" aria-label="对比进度" className="flex-1 min-w-0 accent-primary" disabled={!ready}
            min={0} max={duration} step="any" value={position} onChange={e => sync(e.currentTarget.valueAsNumber, playing)} />
          <span>{duration.toFixed(2)} 秒</span>
          <span className="text-muted-foreground">← / → 逐帧</span>
          {left.src && right.src && (
            <ToggleGroup type="single" size="sm" variant="outline" value={audio}
              onValueChange={side => { if (side === 'left' || side === 'right') onAudio(side); }}>
              <ToggleGroupItem className="w-16" value="left">{audio === 'left' && <Volume2 />}听左</ToggleGroupItem>
              <ToggleGroupItem className="w-16" value="right">{audio === 'right' && <Volume2 />}听右</ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>
      )}
    </div>
  );
}
