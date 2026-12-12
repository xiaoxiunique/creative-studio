import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Job, ReviewPlan, Version } from '../../../server/types';
import { api, fileUrl, JobCancelled, waitJob } from '../api';
import { useStudio } from '../store';
import { Compare } from './Compare';

export function LocalPreview({ id, version, plan, busy, pause, dismiss }: {
  id: string; version: Version; plan: ReviewPlan; busy: boolean; pause(): void; dismiss(): void;
}) {
  const { refresh, toast } = useStudio();
  const [job, setJob] = useState('');
  const [ready, setReady] = useState<Version>();
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const base = '/api/works/' + id + '/local-preview';
  const path = base + '/' + job;
  const ranges = plan.kind === 'shots' ? plan.selections.filter(key => key.startsWith('range:'))
    .map(key => key.split(':').slice(1).map(n => Number(n) / 30)) : [];
  const span = ranges.length ? [Math.min(...ranges.map(r => r[0])), Math.max(...ranges.map(r => r[1]))] : undefined;
  async function prepare() {
    pause(); setSaving(true);
    try {
      const task = await api.post<Job>(base, { versionN: version.n, plan });
      setJob(task.id); setSaving(false);
      await waitJob(task.id);
      const info = await api.get<Pick<Version, 'n' | 'edit' | 'changedSegmentIds'>>(base + '/' + task.id + '/info');
      pause();
      setReady({ ...version, ...info });
      dialog.current?.showModal();
    } catch (e) {
      setJob('');
      if (!(e instanceof JobCancelled)) toast((e as Error).message);
    } finally { setSaving(false); }
  }
  async function finish(apply: boolean) {
    setSaving(true);
    try {
      await api.post(path + (apply ? '/apply' : '/discard'));
      if (apply) { await refresh(); toast('已保存新版，原版保留'); }
    } catch (e) { toast((e as Error).message); }
    finally {
      dialog.current?.close(); setJob(''); setReady(undefined); setSaving(false);
    }
  }
  return <div>
    {job && !ready ? <>
      <span role="status"><i className="spin" /> 正在制作预览…</span>
      <button className="btn ghost sm" onClick={() => api.post('/api/jobs/' + job + '/cancel').catch(e => toast(e.message))}>取消预览</button>
    </> : <>
      <button disabled={busy || saving} onClick={dismiss}>暂不改</button>
      <button className="btn sm" disabled={busy || saving} onClick={prepare}>预览修改</button>
    </>}
    {createPortal(<dialog ref={dialog} className="local-preview" aria-label="局部修改预览"
      onCancel={e => { e.preventDefault(); if (!saving) finish(false); }}>
      {ready && <Compare id={id} parent={version} version={ready} close={() => finish(false)}
        preview={{ url: fileUrl(path), saving, span, apply: () => finish(true) }} />}
    </dialog>, document.body)}
  </div>;
}
