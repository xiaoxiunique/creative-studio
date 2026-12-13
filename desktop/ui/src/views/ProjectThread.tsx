import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import type { Job, Project, ProjectReply } from '../../../server/types';
import { api, newClientId } from '../api';
import { when } from '../meta';
import { go, useStudio } from '../store';
import { AssistantText } from '../work/AssistantText';

export function ProjectThread({ project }: { project: Project }) {
  const { refresh, works, materials } = useStudio();
  const [replies, setReplies] = useState<ProjectReply[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, write] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const batch = useRef('');
  const path = '/api/projects/' + project.id;
  useEffect(() => {
    let active = true;
    api.get<ProjectReply[]>(path + '/replies').then(rows => {
      if (active) setReplies(rows);
    }).catch(e => { if (active) fail(e.message); });
    return () => { active = false; };
  }, [path, project]);
  useEffect(() => {
    if (open && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, replies.length]);
  const send = async () => {
    if (busy || !draft.trim()) return;
    fail(''); wait(true);
    batch.current ||= newClientId();
    try {
      const reply = await api.post<ProjectReply>(path + '/chat', {
        text: draft.trim(), materialIds: [], batchId: batch.current, tzOffset: -new Date().getTimezoneOffset(),
      });
      setReplies(list => list.some(row => row.id === reply.id) ? list : [...list, reply]);
      write(''); batch.current = '';
      await refresh();
    } catch (e) { fail((e as Error).message); }
    finally { wait(false); }
  };
  const start = async (brief: string, materialIds: string[], proposalId: string) => {
    fail(''); wait(true);
    try {
      const job = await api.post<Job>(path + '/brief', { brief, materialIds, proposalId });
      await refresh();
      if (job.workId) go('#/works/' + job.workId);
    } catch (e) { fail((e as Error).message); }
    finally { wait(false); }
  };
  return <section className="project-thread">
    <button className="thread-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <b>项目对话{replies.length ? ' · ' + replies.length : ''}</b>
      <span>{open ? '手机与 Mac 同步' : replies.at(-1)?.userText || '接着手机上的话题聊'}</span>
      {open ? '收起 ↑' : '展开 ↓'}
    </button>
    {open && <>
      <div ref={log} className="thread-log" role="log">
        {!replies.length && <p>可以问我素材里有什么，或聊聊下一条片子。</p>}
        {replies.map(r => <article key={r.id}>
          <small>{when(r.createdAt)}</small>
          {r.materialIds?.map(id => {
            const m = materials.find(item => item.id === id && item.projectId === project.id);
            return m && <Button variant="outline" size="xs" key={id} onClick={() => go('#/lib?focus=' + id)}>
              {m.filename || m.text?.slice(0, 24) || '查看素材'}</Button>;
          })}
          {r.userText && <div className="review-mine">{r.userText}</div>}
          <AssistantText text={r.text} />
          {!r.workId && r.brief && !replies.slice(replies.indexOf(r) + 1).some(x => x.workId) &&
            <Button size="sm" disabled={busy}
              onClick={() => start(r.brief!, r.materialIds ?? [], r.id)}>开始制作</Button>}
          {r.workId && works.some(w => w.id === r.workId && w.projectId === project.id) &&
            <Button variant="outline" size="sm" onClick={() => go('#/works/' + r.workId)}>打开作品 →</Button>}
        </article>)}
      </div>
      <form onSubmit={e => { e.preventDefault(); void send(); }}>
        <Input aria-label="继续项目对话" placeholder="继续聊，或告诉我接下来怎么做…" maxLength={2000}
          disabled={busy} value={draft} onChange={e => { write(e.target.value); batch.current = ''; }} />
        <Button size="sm" disabled={busy || !draft.trim()}>{busy ? '正在回复…' : '发送'}</Button>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
