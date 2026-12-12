import { useRef, useState } from 'react';
import type { Version } from '../../../server/types';
import { videoUrl } from '../api';
import { changeRange, timeline } from './timeline';

const ratio = (v: Version) => (v.motion?.ratio ?? '9:16').replace(':', '/');

export function Compare({ id, parent, version, close, preview }: {
  id: string; parent: Version; version: Version; close(): void;
  preview?: { url: string; span?: number[]; apply(): void; saving: boolean };
}) {
  const [side, setSide] = useState(false);
  const [split, setSplit] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const ranges = changeRange(timeline(parent.edit.segments), timeline(version.edit.segments), version.changedSegmentIds);
  const spans = preview?.span ? [preview.span, preview.span] : [ranges.before, ranges.after];
  const players = () => Array.from(box.current!.querySelectorAll('video'));
  const pause = () => { players().forEach(v => v.pause()); setPlaying(false); };
  const play = async () => {
    setError('');
    setPlaying(true);
    try {
      await Promise.all(players().map(async (v, i) => {
        v.currentTime = spans[i][0];
        if (spans[i][1] > spans[i][0]) await v.play();
      }));
    } catch {
      if (box.current) { pause(); setError('视频还没就绪，请再试一次'); }
    }
  };
  return <div className="split on">
    <div className="sh"><b>{preview ? '局部预览 · 尚未保存' : '对比改动'}</b>
      <div className="seg2">{['滑动', '并排'].map((label, i) => <button key={label} className={side === !!i ? 'on' : ''} onClick={() => setSide(!!i)}>{label}</button>)}</div>
      <button className="btn ghost sm" onClick={close} disabled={preview?.saving}>{preview ? '放弃预览' : '完成'}</button>
      {preview && <button className="btn sm" disabled={preview.saving} onClick={preview.apply}>{preview.saving ? '正在保存…' : '应用为新版'}</button>}
    </div>
    <div className="sbox" ref={box}>
      <div className={side ? 'duo' : 'cmp'} style={side ? undefined : { aspectRatio: ratio(version) }}>
        {[parent, version].map((v, i) => <div key={v.n} className={side ? 'sbs' : 'ly'}
          style={side ? { aspectRatio: ratio(v), width: `calc(100cqh * ${ratio(v)})` }
            : i ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}>
          <video muted={!i} playsInline src={i && preview ? preview.url : videoUrl(id, v.n)}
            onLoadedMetadata={(e) => { e.currentTarget.currentTime = (spans[i][0] + spans[i][1]) / 2; }}
            onTimeUpdate={e => {
              const vid = e.currentTarget;
              if (vid.currentTime >= spans[i][1]) vid.pause();
              if (box.current && players().every(x => x.paused)) setPlaying(false);
            }} />
          {side && <span className="lb" style={{ left: 8 }}>{i && preview ? '预览' : 'v' + v.n}</span>}
        </div>)}
        {!side && <>
          <span className="lb" style={{ left: 8 }}>v{parent.n}</span><span className="lb" style={{ right: 8 }}>{preview ? '预览' : 'v' + version.n}</span>
          <div className="dv" style={{ left: split + '%' }} />
          <input type="range" aria-label="滑动对比新旧画面" value={split} onChange={e => setSplit(+e.target.value)} /></>}
      </div>
    </div>
    <div className="sf"><button className="btn sm" onClick={playing ? pause : play}>{playing ? '暂停' : '同时播放改动段'}</button>
      <span className="muted">{error || (ranges.after[0] === ranges.after[1] ? '新版已删去这段' : preview ? '左侧原版 · 右侧预览，仅播放预览声音' : '左侧原版 · 右侧新版，仅播放新版声音')}</span></div>
  </div>;
}
