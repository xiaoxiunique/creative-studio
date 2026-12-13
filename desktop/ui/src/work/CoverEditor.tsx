import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { titleLayout } from './titleLayout';
import { useEffect, useRef, useState } from 'react';
import type { Version, Work } from '../../../server/types';
import { coverSize } from '../../../server/coverSize';
import { api, coverUrl, videoUrl } from '../api';
import { firstFrame, fmt } from '../meta';
import { go, useStudio } from '../store';
import { indexAt, timeline } from './timeline';
import './cover.css';

function paint(canvas: HTMLCanvasElement, source: HTMLImageElement | HTMLVideoElement, offset: number, title: string) {
  const ctx = canvas.getContext('2d')!;
  ctx.resetTransform();
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  const { width, height } = canvas;
  const scale = Math.max(width / w, height / h);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, (width - w * scale) * offset, (height - h * scale) * offset, w * scale, h * scale);
  if (!title) return;
  const { left, size, lines, bottom, width: usable } = titleLayout(width, height, title);
  const top = bottom - size * (lines.length + 1.5);
  const shade = ctx.createLinearGradient(0, top, 0, height);
  shade.addColorStop(0, 'transparent');
  shade.addColorStop(1, '#000d');
  ctx.fillStyle = shade;
  ctx.fillRect(0, top, width, height - top);
  ctx.fillStyle = 'white';
  ctx.font = 'bold ' + size + 'px "PingFang SC", sans-serif';
  lines.forEach((line, i) => ctx.fillText(line, left, bottom - (lines.length - i - 1) * size * 1.25, usable));

}

export function CoverEditor({ work, version, time, busy }: {
  work: Work; version: Version; time?: number; busy: boolean;
}) {
  const { refresh, toast, projects } = useStudio();
  const size = coverSize(version, projects.find(p => p.id === work.projectId)?.settings.destination);
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const shots = timeline(version.edit.segments);
  const end = Math.max(0, shots.at(-1)!.until - .04);
  const [at, setAt] = useState(Math.min(end, time && time > 0 ? time : firstFrame(version)));
  const [source, setSource] = useState<'video' | 'image' | 'saved'>(work.coverUpdatedAt ? 'saved' : 'video');
  const [image, setImage] = useState('');
  const [offset, setOffset] = useState(.5);
  const [title, setTitle] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const active = indexAt(shots, at);
  const path = '#/works/' + work.id;
  const saved = source === 'saved';

  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);
  useEffect(() => {
    if (source !== 'video') return;
    const player = video.current!;
    if (player.readyState >= 1) player.currentTime = at;
  }, [source, at]);

  function draw(media: HTMLVideoElement | HTMLImageElement) {
    if (media instanceof HTMLVideoElement && (media.seeking || media.readyState < 2 || Math.abs(media.currentTime - at) > .05)) return;
    paint(canvas.current!, media, offset, title.trim());
    setReady(true);
  }
  function frame(t: number) {
    const next = Math.max(0, Math.min(t, end));
    if (source === 'video' && at === next) return;
    setError(''); setReady(false); setAt(next);
    if (source !== 'video') { setSource('video'); setOffset(.5); }
  }
  function jump(i: number) {
    const shot = shots[i];
    frame((shot.at + shot.until) / 2);
  }
  async function save() {
    setSaving(true); setError('');
    try {
      const blob = await new Promise<Blob | null>(resolve => canvas.current!.toBlob(resolve, 'image/jpeg', .96));
      if (!blob) throw new Error('封面导出失败，请重新选择画面');
      const form = new FormData();
      form.set('file', blob, 'cover.jpg');
      await api.upload('/api/works/' + work.id + '/versions/' + version.n + '/cover', form);
      await refresh();
      setSource('saved'); setTitle(''); setOffset(.5); setReady(false);
      toast('封面已保存，视频未改动');
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  const mediaError = () => { setReady(false); setError('画面读取失败，请重新选择。'); };
  return <section className="view on cover-editor">
    <header><button onClick={() => go(path + (time ? '?t=' + time : ''))}>‹ 返回审片</button>
      <h2>作品封面</h2><span>v{version.n} · {work.title}</span>
      {work.coverUpdatedAt && <Button asChild variant="outline" size="sm"><a href={coverUrl(work)} download={work.title + '.jpg'}>下载已存封面</a></Button>}
      <Button size="sm" disabled={busy || saving || !ready || saved} onClick={save}>
        {saving ? '保存中…' : saved ? '已保存' : '设为封面'}
      </Button>
    </header>
    <div className="cover-layout">
      <div className="cover-proof">
        <canvas ref={canvas} width={size.width} height={size.height} aria-label="封面预览" />
        {!ready && <span role="status">{error || '正在载入画面…'}</span>}
        <small>{saved ? '当前封面' : '预览 · 尚未保存'}　·　{size.ratio}　·　{size.width} × {size.height}</small>
      </div>
      <fieldset disabled={saving}>
        <h3>选择封面画面</h3>
        <p>从视频里挑一帧，或用自己设计的图片。封面单独保存，不影响视频和配音。</p>
        {work.coverUpdatedAt && <button className="cover-current" onClick={() => {
          if (saved) return;
          setReady(false); setError(''); setSource('saved'); setOffset(.5); setTitle('');
        }}><img src={coverUrl(work)} alt="" />当前封面<span>{saved ? '正在查看' : '查看 ›'}</span></button>}
        <div className="cover-source">
          <button aria-pressed={source === 'video'} onClick={() => frame(at)}>从视频选帧</button>
          <button aria-pressed={source === 'image'} onClick={() => file.current?.click()}>上传图片</button>
          <input type="file" ref={file} hidden accept="image/jpeg,image/png,image/webp" onChange={e => {
            const picked = e.target.files?.[0];
            if (!picked) return;
            e.target.value = '';
            setImage(URL.createObjectURL(picked)); setSource('image'); setReady(false); setError(''); setOffset(.5);
          }} />
        </div>
        {source === 'video' ? <>
          <video hidden muted playsInline preload="auto" ref={video} src={videoUrl(work.id, version.n)}
            onLoadedMetadata={e => { e.currentTarget.currentTime = at; }} onError={mediaError}
            onLoadedData={e => draw(e.currentTarget)} onSeeked={e => draw(e.currentTarget)} />
          <div className="cover-time"><b>第 {active + 1} 镜</b><span>{at.toFixed(2)} 秒 / {fmt(end + .04)}</span></div>
          <input type="range" aria-label="选择视频画面" min="0" max={end} step=".01" value={at} onChange={e => frame(+e.target.value)} />
          <div className="cover-time">
            <button disabled={!active} onClick={() => jump(active - 1)}>‹ 上一镜</button>
            <button disabled={active === shots.length - 1} onClick={() => jump(active + 1)}>下一镜 ›</button>
          </div>
        </> : <img ref={photo} hidden src={saved ? coverUrl(work) : image} onLoad={e => draw(e.currentTarget)} onError={mediaError} alt="" />}
        {!saved && <>
          <label>裁切位置<input type="range" min="0" max="1" step=".01" value={offset} disabled={!ready}
            onChange={e => {
              const value = +e.target.value;
              setOffset(value);
              paint(canvas.current!, video.current ?? photo.current!, value, title.trim());
            }} /></label>
          <label>封面标题 <small>选填</small><Input type="text" placeholder="输入标题，或保留原画面" maxLength={22} value={title} disabled={!ready}
            onChange={e => {
              setTitle(e.target.value);
              paint(canvas.current!, video.current ?? photo.current!, offset, e.target.value.trim());
            }} /></label>
        </>}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </div>
  </section>;
}
