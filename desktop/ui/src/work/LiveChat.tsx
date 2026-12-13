import { Disclosure } from '../components/Disclosure';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { AssistantText } from './AssistantText';
import { MaterialPicker } from './MaterialPicker';
import { useStudio } from '../store';
import { uploadFiles } from '../views/uploadFiles';
import { useEffect, useState } from 'react';
import type { Job } from '../../../server/types';
import { api, fileUrl } from '../api';

const key = (work: string) => 'interjection:' + work;

export function SavedInterjection({ id, restore }: { id: string; restore(text: string, ids: string[]): void }) {
  const [dismissed, dismiss] = useState(false);
  const raw = sessionStorage.getItem(key(id));
  if (!raw || dismissed) return null;
  const draft = JSON.parse(raw);
  function clear() { sessionStorage.removeItem(key(id)); dismiss(true); }
  return <div>插话未发送 · {draft.ids.length} 份附件
    <Button type="button" size="sm" variant="secondary" onClick={() => { restore(draft.text || '请参考补充素材', draft.ids); clear(); }}>带入下一轮草稿</Button>
    <Button type="button" variant="ghost" size="sm" onClick={clear}>丢弃</Button>
  </div>;
}

export function LiveChat({ job }: { job?: Job }) {
  const { refresh } = useStudio();
  const [saved] = useState(() => {
    const raw = job?.workId && sessionStorage.getItem(key(job.workId));
    const draft = raw && JSON.parse(raw);
    return draft && draft.job === job?.id ? draft : null;
  });
  const [ids, select] = useState<string[]>(saved?.ids ?? []);
  const [text, write] = useState<string>(saved?.text ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!job?.workId || !job.canInterject) return;
    const k = key(job.workId);
    if (text || ids.length) sessionStorage.setItem(k, JSON.stringify({ text, ids, job: job.id }));
    else if (JSON.parse(sessionStorage.getItem(k) ?? 'null')?.job === job.id) sessionStorage.removeItem(k);
  }, [job?.workId, job?.canInterject, job?.id, text, ids]);
  if (!job || job.status !== 'running' || job.videoAction !== 'film') return null;
  const lines = job.log.slice(2);
  const recent = lines.slice(-5);
  const frame = lines.findLast(line => line.startsWith('preview:'));
  const waiting = lines.findLast(line => /^(等你回复：|你：)/.test(line))?.startsWith('等你回复：');
  const send = async (interrupt = false) => {
    if ((!text.trim() && !ids.length) || sending) return;
    setSending(true);
    try {
      await api.post('/api/jobs/' + job.id + '/message', { message: text, materialIds: ids, ...(interrupt && { interrupt }) });
      if (job.workId) sessionStorage.removeItem(key(job.workId));
      write(''); select([]); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  };
  return <div className="live-chat">
    <div role="log">
      {lines.length > 5 && <Disclosure title="之前的进展">{lines.slice(0, -5).filter(l => !l.startsWith('preview:')).map((l,i) => <AssistantText key={i} text={l} />)}</Disclosure>}
      {frame && <img src={fileUrl('/api/works/' + job.workId + '/previews/' + frame.slice(8))} alt="助手自查画面" />}
      {recent.filter(l => !l.startsWith('preview:')).map((l, i) => <div key={i} className={l.startsWith('等你回复：') ? 'question' : ''}><AssistantText text={l} /></div>)}
    </div>
    {job.canInterject && <>
      {job.projectId && <fieldset disabled={sending} className="live-files">
        <MaterialPicker projectId={job.projectId} ids={ids} change={select} />
        <Button asChild variant="outline" size="xs"><label>{sending ? '处理中…' : '上传文件'}
          <input type="file" hidden multiple onChange={async e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            setSending(true);
            try {
              setError('');
              for (const file of files) {
                const [item] = await uploadFiles([file], job.projectId!);
                select(list => [...list, item.id]);
              }
            } catch (err) { setError((err as Error).message); }
            finally { setSending(false); void refresh(); }
          }} />
        </label></Button>
      </fieldset>}
      <small>{waiting ? '回复后，助手会继续制作。' : '助手最晚在本轮结束时查看消息。打断会停止制作，未交付的样片会丢弃。'}</small>
      <form onSubmit={e => { e.preventDefault(); void send(); }}>
      <Input value={text} maxLength={2000} aria-label="补充要求" placeholder={waiting ? '回复助手…' : '随时补充想法…'}
        onChange={e => write(e.target.value)} disabled={sending} />
      {!waiting && <Button type="button" variant="outline" size="sm" disabled={sending || (!text.trim() && !ids.length)} onClick={() => void send(true)}>打断并发送</Button>}
      <Button size="sm" disabled={sending || (!text.trim() && !ids.length)}>{waiting ? '回复' : '发送'}</Button>
    </form></>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
