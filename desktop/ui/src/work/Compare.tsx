import { useRef, useState } from 'react';
import type { Version } from '../../../server/types';
import { videoUrl } from '../api';
import { SpokenLines } from './SpokenLines';
import { changeRange, indexAt, timeline } from './timeline';

const ratio = (v: Version) => (v.aspectRatio ?? v.motion?.ratio ?? '9:16').replace(':', '/');

export function Compare({ id, parent, version, close }: {
  id: string; parent: Version; version: Version; close(): void;
}) {
  const [side, setSide] = useState(false);
  const [split, setSplit] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [times, setTimes] = useState([0, 0]);
  const [before, after] = [parent, version].map((v,i) => {
    const shots = timeline(v.edit.segments);
    return shots[indexAt(shots, times[i])];
  });
  const ranges = changeRange(timeline(parent.edit.segments), timeline(version.edit.segments), version.changedSegmentIds);
  // Earlier agent versions only sampled frames, so their range can miss a change.
  const whole = (version.materialIds && !version.frameChecked) ||
    (!version.changedSegmentIds.length && !version.removedSegments);
  const spans = whole ? [parent, version].map(v => [0, timeline(v.edit.segments).at(-1)!.until]) : [ranges.before, ranges.after];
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
    <div className="sh"><b>对比改动</b>
      <div className="seg2">{['滑动', '并排'].map((label, i) => <button key={label} className={side === !!i ? 'on' : ''} onClick={() => setSide(!!i)}>{label}</button>)}</div>
      <button className="btn ghost sm" onClick={close}>完成</button>
    </div>
    <div className="sbox" ref={box}>
      <div className={side ? 'duo' : 'cmp'} style={side ? undefined : { aspectRatio: ratio(version) }}>
        {[parent, version].map((v, i) => <div key={v.n} className={side ? 'sbs' : 'ly'}
          style={side ? { aspectRatio: ratio(v), width: `calc(100cqh * ${ratio(v)})` }
            : i ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}>
          <video muted={!i} playsInline src={videoUrl(id, v.n)}
            onLoadedMetadata={(e) => { e.currentTarget.currentTime = (spans[i][0] + spans[i][1]) / 2; }}
            onTimeUpdate={e => {
              const vid = e.currentTarget;
              setTimes(t => i ? [t[0], vid.currentTime] : [vid.currentTime, t[1]]);
              if (vid.currentTime >= spans[i][1]) vid.pause();
              if (box.current && players().every(x => x.paused)) setPlaying(false);
            }} />
          {side && <span className="lb" style={{ left: 8 }}>{'v' + v.n}</span>}
        </div>)}
        {!side && <>
          <span className="lb" style={{ left: 8 }}>v{parent.n}</span><span className="lb" style={{ right: 8 }}>{'v' + version.n}</span>
          <div className="dv" style={{ left: split + '%' }} />
          <input type="range" aria-label="滑动对比新旧画面" value={split} onChange={e => setSplit(+e.target.value)} /></>}
      </div>
    </div>
    <SpokenLines shot={after} previous={before} />
    <div className="sf"><button className="btn sm" onClick={playing ? pause : play}>{playing ? '暂停' : whole ? '同时播放全片' : '同时播放改动段'}</button>
      <span className="muted">{error || (!whole && ranges.after[0] === ranges.after[1] ? '新版已删去这段' : '左侧原版 · 右侧新版，仅播放新版声音')}</span></div>
  </div>;
}
