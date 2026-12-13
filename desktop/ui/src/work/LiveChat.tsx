import { AssistantText } from './AssistantText';
import { MaterialPicker } from './MaterialPicker';
import { useStudio } from '../store';
import { uploadFiles } from '../views/uploadFiles';
import { useState } from 'react';
import type { Job } from '../../../server/types';
import { api, fileUrl } from '../api';

export function LiveChat({ job }: { job?: Job }) {
  const { refresh } = useStudio();
  const [ids, select] = useState<string[]>([]);
  const [text, write] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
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
      write(''); select([]); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  };
  return <div className="live-chat">
    <div role="log">
      {lines.length > 5 && <details><summary>之前的进展</summary>{lines.slice(0, -5).filter(l => !l.startsWith('preview:')).map((l,i) => <AssistantText key={i} text={l} />)}</details>}
      {frame && <img src={fileUrl('/api/works/' + job.workId + '/previews/' + frame.slice(8))} alt="助手自查画面" />}
      {recent.filter(l => !l.startsWith('preview:')).map((l, i) => <div key={i} className={l.startsWith('等你回复：') ? 'question' : ''}><AssistantText text={l} /></div>)}
    </div>
    {!job.log.includes('正在检查成片') && <>
      {job.projectId && <fieldset disabled={sending} className="live-files">
        <MaterialPicker projectId={job.projectId} ids={ids} change={select} />
        <label className="btn ghost xs">{sending ? '处理中…' : '上传文件'}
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
        </label>
      </fieldset>}
      <small>普通消息在助手下次查收时读取，最晚在本轮结束。打断会停止当前操作，按新要求继续。</small>
      <form onSubmit={e => { e.preventDefault(); void send(); }}>
      <input value={text} maxLength={2000} aria-label="插话" placeholder={waiting ? '回复助手…' : '随时补充想法…'}
        onChange={e => write(e.target.value)} disabled={sending} />
      {!waiting && <button type="button" className="btn ghost sm" disabled={sending || (!text.trim() && !ids.length)} onClick={() => void send(true)}>打断并发送</button>}
      <button className="btn sm" disabled={sending || (!text.trim() && !ids.length)}>{waiting ? '回复' : '发送'}</button>
    </form></>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
