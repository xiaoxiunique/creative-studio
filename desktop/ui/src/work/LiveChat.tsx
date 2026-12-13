import { useState } from 'react';
import type { Job } from '../../../server/types';
import { api, fileUrl } from '../api';

export function LiveChat({ job }: { job?: Job }) {
  const [text, write] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  if (!job || job.status !== 'running' || !job.videoAction) return null;
  const lines = job.log.slice(2);
  const recent = lines.slice(-5);
  const frame = lines.findLast(line => line.startsWith('preview:'));
  const waiting = lines.findLast(line => /^(等你回复：|你：)/.test(line))?.startsWith('等你回复：');
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await api.post('/api/jobs/' + job.id + '/message', { message: text });
      write(''); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  };
  return <div className="live-chat">
    <div role="log">
      {lines.length > 5 && <details><summary>之前的进展</summary>{lines.slice(0, -5).filter(l => !l.startsWith('preview:')).map((l,i) => <p key={i}>{l}</p>)}</details>}
      {frame && <img src={fileUrl('/api/works/' + job.workId + '/previews/' + frame.slice(8))} alt="助手自查画面" />}
      {recent.filter(l => !l.startsWith('preview:')).map((l, i) => <p key={i} className={l.startsWith('等你回复：') ? 'question' : ''}>{l}</p>)}
    </div>
    {job.log.at(-1) !== '正在检查成片' && <form onSubmit={e => { e.preventDefault(); void send(); }}>
      <input value={text} maxLength={2000} aria-label="插话" placeholder={waiting ? '回复助手…' : '随时补充想法…'}
        onChange={e => write(e.target.value)} disabled={sending} />
      <button className="btn sm" disabled={sending || !text.trim()}>{waiting ? '回复' : '发送'}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
