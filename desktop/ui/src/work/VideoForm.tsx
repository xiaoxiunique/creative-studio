import { useEffect, useRef, useState } from 'react';
import { videoInput, type CreationControls, type VideoSettings } from './videoInput';
import type { AgentChoice, Job, Material, Original, Version, Work } from '../../../server/types';
import { api } from '../api';
import { fmt, maker } from '../meta';
import { go, useStudio } from '../store';
import { Footage } from './Footage';
import { sentences } from '../../../server/sentences';
import { OpeningPicker } from './Original';
import { MaterialPreview } from '../views/Materials';
import type { VideoProgress } from './videoProgress';
import './video-form.css';

type Catalog = { voices: { id: string; title: string; summary: string }[] };

function CancelVideo({ id, redo, single, asset }: { id: string; asset: boolean; redo: boolean; single: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [stopping, setStopping] = useState(false);
  const { refresh, toast } = useStudio();
  const cancel = async () => {
    if (stopping) return;
    setStopping(true);
    dialog.current?.close();
    try {
      await api.post('/api/jobs/' + id + '/cancel');
      toast('已取消制作，本次生成的文件已删除');
    } catch (e) { toast((e as Error).message); }
    finally { await refresh(); setStopping(false); }
  };
  return <>
    <button className="btn ghost xs" disabled={stopping} aria-busy={stopping} onClick={() => dialog.current?.showModal()}>
      {stopping ? '正在取消…' : '取消制作'}
    </button>
    <dialog ref={dialog} className="cancel-video" aria-labelledby="cancel-title" aria-describedby="cancel-description">
      <h3 id="cancel-title">{asset ? '取消本次修改？' : single ? '取消重做这一镜？' : redo ? '取消重做全片？' : '取消本次制作？'}</h3>
      <p id="cancel-description">本次制作会停止，正在生成的版本和临时文件会被删除。{redo ? '已有版本、批注和原始素材都会保留。' : '脚本和原始素材都会保留。'}</p>
      <div>
        <button className="btn ghost sm" autoFocus onClick={() => dialog.current?.close()}>继续制作</button>
        <button className="btn sm" disabled={stopping} onClick={cancel}>确认取消并删除</button>
      </div>
    </dialog>
  </>;
}

export function VideoStatus({ progress, job, preview }: { progress: VideoProgress; job?: Job; preview?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { title, step, steps, detail } = progress;
  const active = job?.status === 'queued' || job?.status === 'running';
  return <div className="video-status">
    <div className="video-message" role="status">
      <span className="spin" /><strong>{title}</strong><span key={detail}>{detail}</span>
    </div>
    <div className="video-status-actions">
      {job && <time>已用 {fmt(Math.max(0, now - Date.parse(job.createdAt)) / 1000)}</time>}
      {active && (job.videoAction === 'motion' || job.videoAction === 'motion-shot' || job.videoAction === 'asset') && <CancelVideo asset={job.videoAction === 'asset'} single={progress.single} key={job.id} id={job.id} redo={!!preview} />}
    </div>
    <div className="video-steps" aria-hidden="true">
      {steps.map((name, i) => <i key={name} className={i < step ? 'done' : i === step ? 'active' : ''} />)}
    </div>
    <small>{preview ? '原版 v' + preview + ' 会保留。' : ''}{active && '可以离开此页，Mac 会继续制作。'}</small>
  </div>;
}

export function ReferenceImages({ photos, images, originals = [], change }: {
  photos: Material[]; images: string[]; originals?: Original[]; change(ids: string[]): void;
}) {
  return <div className="voice-images">{photos.map(m => {
    const i = images.indexOf(m.id);
    return <button key={m.id} aria-label={m.file} aria-pressed={i >= 0} disabled={originals.some(item => item.materialId === m.id) || (i < 0 && images.length >= 12)}
      onClick={() => change(i < 0 ? [...images, m.id] : images.filter(id => id !== m.id))}>
      <MaterialPreview m={m} />{i >= 0 && <span>{i + 1}</span>}</button>;
  })}</div>;
}

export function VideoForm({ work, controls, version, production, busy, generating, start, suggestion }: {
  work: Work; controls?: CreationControls; version?: Version; production: AgentChoice; busy: boolean;
  start(data: object): void; suggestion?: string; generating: boolean;
}) {
  const { materials } = useStudio();
  const media = materials.filter(m => m.projectId === work.projectId && m.file && ['video', 'photo', 'screenshot'].includes(m.kind));
  const photos = media.filter(m => m.kind !== 'video');
  const lines = sentences(work.script);
  const prior = version?.motion;
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState('');
  const [local, setLocal] = useState<VideoSettings>(() => ({
    voice: prior?.voice ?? 'mac', direction: suggestion || prior?.direction || '',
    images: prior?.images.filter(id => photos.some(m => m.id === id)) ?? [],
    originals: version?.edit.segments.flatMap(s => s.original ?? []) ?? [],
  }));
  const { voice, direction, images, originals } = controls?.value ?? local;
  const change = controls?.change ?? ((patch: Partial<VideoSettings>) => setLocal(prev => ({ ...prev, ...patch })));
  useEffect(() => {
    api.get<Catalog>('/api/motion').then(setCatalog).catch(e => setError(e.message));
  }, []);
  const sound = catalog?.voices.find(v => v.id === voice);
  const online = sound?.summary !== 'Mac 本地配音' && voice !== 'none';
  function choose(items: typeof originals) {
    change({ originals: items, images: images.filter(id => !items.some(item => item.materialId === id)) });
  }
  return <fieldset className="video-form" disabled={busy}>
    {version && <label>想怎么改？<textarea rows={3} maxLength={800} value={direction} onChange={e => change({ direction: e.target.value })}
      placeholder="说说你想调整的画面、节奏或声音…" /></label>}
    {(media.length > 0 || materials.some(m => m.projectId === work.projectId && m.kind === 'note')) &&
      <Footage key={work.id + work.script} work={work} auto={!version} selected={originals} change={choose} />}
    <OpeningPicker media={media} selected={originals} lines={lines} change={choose} />
    <details>
      <summary>{version ? '旁白与参考图' : '补充要求、旁白与参考图'}{images.length > 0 && ' · 已选 ' + images.length + ' 张'}</summary>
      {!version && <label>你最想让观众记住什么？<textarea rows={3} maxLength={800} value={direction} onChange={e => change({ direction: e.target.value })}
        placeholder="可留空，让助手根据脚本构思。" /></label>}
      <label>旁白<select value={voice} onChange={e => change({ voice: e.target.value })}>
        {catalog?.voices.map(v => <option key={v.id} value={v.id}>{v.title} · {v.summary}</option>)}
      </select></label>
      <small>仅供参考 · 助手自行决定是否使用，不保证出现在成片里。</small>
      {photos.length ? <ReferenceImages photos={photos} images={images} originals={originals} change={images => change({ images })} />
        : <button className="btn ghost xs" onClick={() => go('#/lib')}>去素材库添加图片</button>}
    </details>
    {version && <small>按脚本重新生成画面和声音，原版本保留。</small>}
    {online && sound && <small>旁白文本将发送至 {sound.summary} 合成，可能产生费用。</small>}
    {error ? <p role="alert" className="render-status failed">{error}</p> : <div className="video-action">
      <small>{maker(production)} · {sound?.title ?? '正在读取音色…'}</small>
      <button className="btn" disabled={busy || !sound} aria-busy={generating} onClick={controls?.submit ?? (() => start(videoInput(local, work.script)))}>
        {generating ? version ? '正在重做全片…' : '正在制作视频…' : version ? '重做全片' : '制作视频'}
      </button>
    </div>}
  </fieldset>;
}
