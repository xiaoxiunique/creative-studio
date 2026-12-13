import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '../components/ui/dialog';
import { Spinner } from '../components/ui/spinner';
import { Button } from '../components/ui/button';
import { useEffect, useState } from 'react';
import type { Job } from '../../../server/types';
import { api } from '../api';
import { fmt } from '../meta';
import { useStudio } from '../store';
import type { VideoProgress } from './videoProgress';
import './video-form.css';

function CancelVideo({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { refresh, toast } = useStudio();
  const cancel = async () => {
    if (stopping) return;
    setStopping(true);
    setOpen(false);
    try {
      await api.post('/api/jobs/' + id + '/cancel');
      toast('已取消制作');
    } catch (e) { toast((e as Error).message); }
    finally { await refresh(); setStopping(false); }
  };
  return <>
    <Button variant="outline" size="xs" disabled={stopping} aria-busy={stopping} onClick={() => setOpen(true)}>
      {stopping ? '正在取消…' : '取消制作'}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>取消本次制作？</DialogTitle>
        <DialogDescription>这次未完成的成片不会保存。已有版本、批注和素材都会保留。</DialogDescription>
        <DialogFooter>
          <Button variant="outline" size="sm" autoFocus onClick={() => setOpen(false)}>继续制作</Button>
          <Button variant="destructive" size="sm" disabled={stopping} onClick={cancel}>确认取消</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
      <Spinner /><strong>{title}</strong><span key={detail}>{detail}</span>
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
