import { useEffect, useRef, useState } from 'react';
import type { Job } from '../../../server/types';
import { api } from '../api';
import { fmt } from '../meta';
import { useStudio } from '../store';
import type { VideoProgress } from './videoProgress';
import './video-form.css';

function CancelVideo({ id }: { id: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [stopping, setStopping] = useState(false);
  const { refresh, toast } = useStudio();
  const cancel = async () => {
    if (stopping) return;
    setStopping(true);
    dialog.current?.close();
    try {
      await api.post('/api/jobs/' + id + '/cancel');
      toast('已取消制作');
    } catch (e) { toast((e as Error).message); }
    finally { await refresh(); setStopping(false); }
  };
  return <>
    <button className="btn ghost xs" disabled={stopping} aria-busy={stopping} onClick={() => dialog.current?.showModal()}>
      {stopping ? '正在取消…' : '取消制作'}
    </button>
    <dialog ref={dialog} className="cancel-video" aria-labelledby="cancel-title" aria-describedby="cancel-description">
      <h3 id="cancel-title">取消本次制作？</h3>
      <p id="cancel-description">停止制作，不保存这次成片。已有版本、批注和素材都会保留。</p>
      <div>
        <button className="btn ghost sm" autoFocus onClick={() => dialog.current?.close()}>继续制作</button>
        <button className="btn sm" disabled={stopping} onClick={cancel}>确认取消</button>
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
      {active && <CancelVideo key={job.id} id={job.id} />}
    </div>
    <div className="video-steps" aria-hidden="true">
      {steps.map((name, i) => <i key={name} className={i < step ? 'done' : i === step ? 'active' : ''} />)}
    </div>
    <small>{preview ? '原版 v' + preview + ' 会保留。' : ''}{active && '可以离开此页，Mac 会继续制作。'}</small>
  </div>;
}
