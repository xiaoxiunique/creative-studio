import { useState, type PointerEvent, type RefObject } from 'react';
import type { Comment } from '../../../server/types';
import { frameAt, frameMention, selectionMention, type Mention } from '../../../server/reviewMentions';
import { fmt } from '../meta';
import type { Shot } from './timeline';
import './selection.css';

type Point = { x: number; y: number };
const clamp = (n: number) => Math.max(0, Math.min(1, n));

function point(e: PointerEvent<HTMLDivElement>): Point {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
}

function rect(a: Point, b: Point) {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { left: x * 100 + '%', top: y * 100 + '%', width: Math.abs(a.x - b.x) * 100 + '%', height: Math.abs(a.y - b.y) * 100 + '%' };
}

export function Player({ video, src, shots, active, time, start, comments, update, seek, cite }: {
  video: RefObject<HTMLVideoElement | null>; src: string; shots: Shot[]; active: number; cite?(item: Mention): void;
  time: number; start: number; comments: Comment[]; update(t: number): void; seek(t: number): void;
}) {
  const total = shots.at(-1)!.until;
  const [boxing, setBoxing] = useState(false);
  const [box, setBox] = useState<[Point, Point]>();
  const [range, setRange] = useState<[number, number]>();
  const [aspect, setAspect] = useState(9 / 16);
  const picture = { aspectRatio: aspect, width: 'min(100%, ' + aspect * 100 + 'cqh)' };
  const current = () => frameAt(video.current?.currentTime ?? time, total);
  const step = (delta: number) => seek((frameAt((current() + delta) / 30, total) + .03) / 30);
  const cancel = () => { setBoxing(false); setBox(undefined); setRange(undefined); };
  function reference(id: string) {
    const m = selectionMention(id, total);
    if (m) cite?.(m);
    cancel();
  }
  function span(a: number, b: number) {
    return [frameAt(Math.min(a, b), total), Math.min(Math.round(total * 30), Math.ceil(Math.max(a, b) * 30))];
  }
  return <div className="review-player" onKeyDown={e => {
    if (e.key === 'Escape') cancel();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }}>
    <div className="preview-wrap">
      <video className="screening" style={picture} ref={video} src={src} controls={!boxing} playsInline
        onLoadedMetadata={e => {
          const v = e.currentTarget;
          setAspect(v.videoWidth / v.videoHeight);
          seek(start);
        }} onPlay={cancel} onTimeUpdate={e => update(e.currentTarget.currentTime)} />
      {boxing && cite && <div className="picture-select" style={picture}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setBox([point(e), point(e)]);
        }}
        onPointerMove={e => { if (box) setBox([box[0], point(e)]); }}
        onPointerCancel={cancel} onPointerUp={e => {
          if (!box) return;
          const a = box[0], b = point(e);
          const [x, y, r, d] = [Math.min(a.x,b.x), Math.min(a.y,b.y), Math.max(a.x,b.x), Math.max(a.y,b.y)].map(n => Math.round(n * 1000));
          if (r - x < 5 || d - y < 5) { setBox(undefined); return; }
          reference(['region', current(), x, y, r - x, d - y].join(':'));
        }}>
        {box ? <i style={rect(...box)} /> : <span>拖动框选，松开引用</span>}
      </div>}
    </div>
    <div className="frame-tools" role="group" aria-label="逐帧与引用">
      <button title="上一帧（←）" aria-label="上一帧" onClick={() => step(-1)}>‹</button>
      <time>{(frameAt(time, total) / 30).toFixed(3)} s</time>
      <button title="下一帧（→）" aria-label="下一帧" onClick={() => step(1)}>›</button>
      {cite && <>
        <button onClick={() => {
          video.current?.pause(); cancel();
          cite(frameMention(Math.round(current() * 1000 / 30)));
        }}>＋ 引用当前帧</button>
        <button aria-pressed={boxing} onClick={() => {
          video.current?.pause(); cancel(); setBoxing(!boxing);
        }}>{boxing ? '取消框选' : '框选画面'}</button>
        <small>{range ? span(...range).map(n => (n / 30).toFixed(2)).join(' – ') + ' 秒' : '拖动时间轴引用片段'}</small>
      </>}
    </div>
    <div className="controls">
      <span className="muted">{fmt(time)}</span>
      <div className="segs" onPointerDown={e => {
        if (e.button !== 0 || (e.target as Element).closest('.pin')) return;
        cancel(); video.current?.pause();
        e.currentTarget.setPointerCapture(e.pointerId);
        const t = point(e).x * total;
        setRange([t, t]);
      }} onPointerMove={e => { if (range) setRange([range[0], point(e).x * total]); }}
      onPointerCancel={cancel} onPointerUp={e => {
        if (!range) return;
        const t = point(e).x * total;
        if (cite && Math.abs(t - range[0]) / total * e.currentTarget.clientWidth >= 3) {
          const [a,b] = span(range[0], t);
          seek(a / 30 + .001);
          reference('range:' + a + ':' + b);
        } else { seek(t); cancel(); }
      }}>
        {shots.map((s, i) => <button key={s.id} aria-label={'跳到第 ' + (i + 1) + ' 段'} className={'sg' + (active === i ? ' sel' : '')}
          style={{ flex: s.until - s.at }} onClick={e => { if (!e.detail) seek(s.at); }}>
          <i style={{ width: Math.min(100, Math.max(0, 100 * (time - s.at) / (s.until - s.at))) + '%' }} /></button>)}
        {range && cite && <i className="selected-time" style={{ left: Math.min(...range) / total * 100 + '%',
          width: Math.abs(range[1] - range[0]) / total * 100 + '%' }} />}
        {comments.map(c => <button key={c.id} className="pin" onClick={() => seek(c.atSec)} title={c.text} style={{ left: Math.min(100, c.atSec / total * 100) + '%' }} />)}
      </div>
      <span className="muted">{fmt(total)}</span>
    </div>
  </div>;
}
