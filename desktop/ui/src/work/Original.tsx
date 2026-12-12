import { useRef, useState } from 'react';
import type { Material, Original } from '../../../server/types';
import { fileUrl } from '../api';
import { Sheet } from '../shell/Sheet';
import { go } from '../store';
import { MaterialPreview } from '../views/Materials';

const url = (id: string) => fileUrl('/api/materials/' + id + '/file');

export function Recording({ clip, save, close }: { clip: Original; save?(clip: Original): void; close(): void }) {
  const inline = clip.sentence != null;
  const video = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(clip.start);
  const [end, setEnd] = useState(clip.end);
  const [failed, setFailed] = useState(false);
  const valid = start >= 0 && end <= duration && end - start >= 0.5 && end - start <= 15;
  function seek(time: number) {
    if (!video.current || !Number.isFinite(time)) return;
    video.current.pause();
    video.current.currentTime = time;
  }
  return <Sheet label={save ? '截取视频' : '查看原片'} onClose={close}>
    <h3>{save ? '截取视频' : '查看原片'}</h3>
    <p className="sd">{save ? inline ? '选取 0.5–15 秒，自动变速适配本句，保留旁白。' : '选取 0.5–15 秒，保留原声。确认后替换已选片头。' : '成片使用了 ' + start + '–' + end + ' 秒。'}</p>
    <video className="original-preview" ref={video} src={url(clip.materialId)} controls
      onLoadedMetadata={e => {
        const total = e.currentTarget.duration;
        if (!Number.isFinite(total)) return setFailed(true);
        setDuration(total);
        if (!clip.end) setEnd(Math.min(5, Math.floor(total * 100) / 100));
        seek(clip.start);
      }} onError={() => setFailed(true)} onTimeUpdate={e => {
        if (!e.currentTarget.paused && e.currentTarget.currentTime >= end) e.currentTarget.pause();
      }} />
    {failed ? <p role="alert">原片缺失或无法播放，请重新选择。</p> : save && duration > 0 && <>
      <div className="original-range">
        <label>开始（秒）<input type="number" min={0} max={duration} step={0.1} value={Number.isFinite(start) ? start : ''}
          onChange={e => { setStart(e.target.valueAsNumber); seek(e.target.valueAsNumber); }} /></label>
        <label>结束（秒）<input type="number" min={0} max={duration} step={0.1} value={Number.isFinite(end) ? end : ''}
          onChange={e => { setEnd(e.target.valueAsNumber); seek(e.target.valueAsNumber); }} /></label>
        <span>{valid ? '共 ' + (end - start).toFixed(2) + ' 秒' : '请检查起止时间'}</span>
      </div>
      <div className="original-range">{['设为起点', '设为终点'].map((label, i) =>
        <button className="btn ghost xs" key={label} onClick={() => {
          video.current?.pause();
          (i ? setEnd : setStart)(Math.floor((video.current?.currentTime ?? 0) * 100) / 100);
        }}>{label}</button>)}</div>
    </>}
    <div className="sf">
      <button className="btn ghost sm" onClick={close}>{save ? '取消' : '关闭'}</button>
      <button className="btn ghost sm" disabled={!valid || failed} onClick={() => {
        seek(start); void video.current?.play();
      }}>播放选段</button>
      {save && <button className="btn sm" disabled={!valid || failed} onClick={() => save({ ...clip, start, end })}>{inline ? '配给第 ' + (clip.sentence! + 1) + ' 句' : '用作片头'}</button>}
    </div>
  </Sheet>;
}

export function OriginalLink({ clip, pause }: { clip: Original; pause?(): void }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  return <>
    <button className="btn ghost xs" onClick={() => { pause?.(); setOpen(true); }}>
      {clip.kind === 'video' ? '回看原片 ' + clip.start + '–' + clip.end + ' 秒' : '查看原图'} ›
    </button>
    {open && (clip.kind === 'video' ? <Recording clip={clip} close={() => setOpen(false)} />
      : <Sheet label="查看原图" onClose={() => setOpen(false)}>
        {failed ? <p>原图已缺失</p> : <img className="original-preview" src={url(clip.materialId)} alt="素材原图" onError={() => setFailed(true)} />}
        <div className="sf"><button className="btn sm" onClick={() => setOpen(false)}>关闭</button></div>
      </Sheet>)}
  </>;
}

export function OpeningPicker({ media, selected: all, lines, change: update }: {
  media: Material[]; selected: Original[]; lines: string[]; change(items: Original[]): void;
}) {
  const selected = all.filter(c => c.sentence == null);
  const inserts = all.filter(c => c.sentence != null);
  const change = (items: Original[]) => update([...inserts, ...items]);
  const [editing, setEditing] = useState<Original>();
  const video = selected[0]?.kind === 'video';
  return <>
    {all.map(item => <div className="footage-assignment" key={item.materialId}>
      <div className="footage-source">
        {item.kind === 'image' && <img src={url(item.materialId)} alt="" />}
        {item.kind === 'video' ? <button type="button" className="btn ghost xs"
          onClick={() => setEditing(item)}>调整 · {item.start}–{item.end} 秒</button> : <OriginalLink clip={item} />}
      </div>
      <button className="btn ghost xs" type="button" onClick={() => update(all.filter(x => x !== item))}>移除</button>
      <select aria-label="画面出现位置" value={item.sentence ?? -1} onChange={e => {
        const i = Number(e.target.value);
        update(all.map(x => x === item ? { ...x, sentence: i === -1 ? undefined : i } : x));
      }}>
        <option value={-1} disabled={item.sentence != null && (video || selected.length >= 2 || (selected.length > 0 && item.kind === 'video'))}>片头 · 旁白之前</option>
        {lines.map((line, i) => <option key={i} value={i} disabled={inserts.some(x => x !== item && x.sentence === i)
          || (inserts.length >= 12 && item.sentence == null)}>第 {i + 1} 句 · {line}</option>)}
      </select>
    </div>)}
    {inserts.length > 0 && <small>正文素材随句子展示，视频自动变速，保留旁白和配乐。</small>}
    <details className="original-picker">
    <summary>手选画面{video ? ' · 原片 ' + selected[0].start + '–' + selected[0].end + ' 秒'
      : selected.length ? ' · ' + selected.length + ' 张' : ' · 可选'}</summary>
    <small>选后可指定配给哪句。默认放片头：一段视频保留原声，或 1–2 张图片，每张 2 秒。</small>
    {media.length > 0 ? <div className="voice-images">{media.map((m, i) => {
      const index = selected.findIndex(item => item.materialId === m.id);
      const movie = m.kind === 'video';
      return <button key={m.id} type="button" aria-pressed={index >= 0} aria-label={(movie ? '截取视频 ' : '必出图片 ') + (i + 1)}
        disabled={inserts.some(c => c.materialId === m.id) || (!movie && index < 0 && (selected.length >= 2 || video))}
        onClick={() => {
          if (movie) setEditing(selected[index] ?? { kind: 'video', materialId: m.id, start: 0, end: 0 });
          else if (index >= 0) change(selected.filter(item => item.materialId !== m.id));
          else change([...selected, { kind: 'image', materialId: m.id, start: 0, end: 2 }]);
        }}>
        <MaterialPreview m={m} />{movie ? <span>▶</span> : index >= 0 && <span>{index + 1}</span>}
      </button>;
    })}</div> : <button className="btn ghost xs" onClick={() => go('#/lib')}>去素材库添加原片</button>}
    {!!selected.length && <button className="btn ghost xs" onClick={() => change([])}>清除片头</button>}
    </details>
    {editing && <Recording clip={editing} close={() => setEditing(undefined)}
      save={clip => {
        if (clip.sentence != null) update(all.map(x => x.materialId === clip.materialId ? clip : x));
        else change([clip]);
        setEditing(undefined);
      }} />}
  </>;
}
