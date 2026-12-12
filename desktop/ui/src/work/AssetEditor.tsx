import { useEffect, useRef, useState } from 'react';
import type { Asset, AssetCue, Work } from '../../../server/types';
import { api } from '../api';
import { fmt, when } from '../meta';
import { go, jobFor, useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';
import { uploadFiles } from '../views/uploadFiles';

export function EditLabel({ action }: { action: 'add' | 'image' | 'shot' }) {
  return { add: '配图', image: '换图', shot: '改画面' }[action];
}

export function AssetEditor({ work, version, item, cue, back, accepted }: {
  work: Work; version: number; item: Asset; cue?: AssetCue; back(): void; accepted(): void;
}) {
  const studio = useStudio();
  const file = useRef<HTMLInputElement>(null);
  const [choice, choose] = useState('');
  const [pending, setPending] = useState('');
  const [preview, setPreview] = useState('');
  const [ready, setReady] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const request = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  const target = cue?.target;
  const shot = target?.action === 'shot';
  const base = work.versions.find(v => v.n === version)!;
  const images = studio.materials.filter(m => m.projectId === work.projectId && m.file &&
    ['screenshot', 'photo'].includes(m.kind) && m.id !== target?.materialId);
  const index = base.edit.segments.findIndex(s => s.id === target?.segmentId);
  const job = jobFor(studio.jobs, work.id);
  const locked = version !== work.currentVersion || job?.status === 'queued' || job?.status === 'running';
  const assets = '/api/works/' + work.id + '/versions/' + version + '/assets/';
  const payload = (id: string) => target
    ? { segmentId: target.segmentId, overlayIndex: target.overlayIndex, materialId: id }
    : { voice: id };
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function sample(id: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    choose(id); setPreview(''); setReady(false); setError(''); setPreviewError('');
    try {
      const blob = await api.preview(assets + 'preview', payload(id), controller.signal);
      if (!controller.signal.aborted) setPreview(URL.createObjectURL(blob));
    } catch (e) { if (!controller.signal.aborted) setPreviewError((e as Error).message); }
  }
  function failed() {
    setReady(false); setPreviewError('预览无法播放，请重试。');
  }
  const player = <div className={target ? 'asset-film-sample' : 'asset-voice-sample'}>
    {previewError ? <div role="alert">{previewError}<button className="btn ghost xs" onClick={() => sample(choice)}>重试</button></div>
      : !choice ? <span>选择图片，预览这一段</span>
      : !preview ? <span role="status"><i className="spin" />{target ? '正在合成这一段…' : '正在准备试听…'}</span>
      : target ? <video key={preview} src={preview} controls playsInline autoPlay onCanPlay={() => setReady(true)} onError={failed} />
      : <audio key={preview} src={preview} controls autoPlay onCanPlay={() => setReady(true)} onError={failed} />}
  </div>;

  async function upload(image: File) {
    setPending('正在导入…'); setError('');
    try {
      const [added] = await uploadFiles([image], work.projectId);
      await studio.refresh();
      void sample(added.id);
    } catch (e) { setError((e as Error).message); }
    finally { setPending(''); }
  }
  async function submit() {
    if (pending || locked || !choice.trim() || (!shot && !ready)) return;
    setPending('正在提交…'); setError('');
    try {
      const path = '/api/works/' + work.id;
      if (shot) await api.post(path + '/motion-shot', { versionN: version, segmentId: target.segmentId, instruction: choice.trim() });
      else await api.post(assets + 'edit', payload(choice));
      accepted();
      go('#/works/' + work.id);
      studio.toast('已提交修改，保留原版 v' + version);
      void studio.refresh();
    } catch (e) { setError((e as Error).message); setPending(''); }
  }
  return <div className="asset-preview asset-edit">
    <button className="btn ghost xs" disabled={!!pending} onClick={back}>‹ 返回{item.title}</button>
    <h3>{target ? <>第 {index + 1} 段 · <EditLabel action={target.action} /></> : '更换全片配音'}</h3>
    {cue && <blockquote>{fmt(cue.atSec)}　{base.edit.segments[index]?.caption || cue.label}</blockquote>}
    {shot ? <textarea autoFocus rows={5} maxLength={800} value={choice} onChange={e => choose(e.target.value)}
      placeholder="这一个镜头怎么改？比如：让界面占满画面，突出保存按钮。" />
      : target ? <div className="asset-picture-layout">{player}<div>
        <div className="asset-title"><strong>项目中的图片</strong>
          <input ref={file} type="file" hidden accept="image/*" onChange={e => {
            const image = e.target.files?.[0]; e.target.value = ''; if (image) void upload(image);
          }} />
          <button className="btn ghost xs" disabled={!!pending} onClick={() => file.current?.click()}>＋ 导入图片</button>
        </div>
        {images.length ? <div className="asset-choices">{images.map(m =>
          <button key={m.id} aria-pressed={choice === m.id} disabled={!!pending} onClick={() => sample(m.id)}>
            <MaterialPreview m={m} /><small>{when(m.capturedAt)}</small>
          </button>)}</div> : <small>还没有其他图片。导入后也会保存在项目素材库。</small>}
      </div></div> : <>
        <small>用这条作品的开头试听音色，最多 10 秒。</small>
        {item.voices?.map(v => <button className="asset-voice" key={v.id} aria-pressed={choice === v.id}
          disabled={!!pending} onClick={() => sample(v.id)}>{v.title}<span>{choice === v.id ? '✓ 已选' : '▶ 试听'}</span></button>)}
        {choice && player}
      </>}
    <div className="asset-submit">
      <small>{target ? '只改这一处，其他镜头与声音保持不变。' : base.motion
        ? '沿用原分镜和脚本，按新旁白调整时长并生成小样。' : '按原始口播稿重新配音，保留剪辑和字幕。'}保留 v{version}。</small>
      {error && <p role="alert">{error}</p>}
      <button className="btn" disabled={locked || !!pending || !choice.trim() || (!shot && !ready)} aria-busy={!!pending} onClick={submit}>
        {pending || (locked ? '版本已变化或正在制作' : shot ? '生成新版本' : '确认并生成新版本')}
      </button>
    </div>
  </div>;
}
