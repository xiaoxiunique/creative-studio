import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import type { ConversationSummary, Job, Project, ProjectReply } from '../../../server/types';
import { api, newClientId } from '../api';
import { when } from '../meta';
import { go, useStudio } from '../store';
import { AssistantText } from '../work/AssistantText';

export function ProjectThread({ project }: { project: Project }) {
  const { refresh, works, materials } = useStudio();
  const [replies, setReplies] = useState<ProjectReply[]>([]);
  const [open, setOpen] = useState(false);
  const [threads, setThreads] = useState<ConversationSummary[]>([]);
  const storageKey = 'conversation.' + project.id;
  const [conversationId, select] = useState(() => sessionStorage.getItem(storageKey) ?? '');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[conversationId] ?? '';
  const write = (value: string) => setDrafts(d => ({ ...d, [conversationId]: value }));
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const batch = useRef('');
  const path = '/api/projects/' + project.id;
  useEffect(() => {
    let active = true;
    api.get<ConversationSummary[]>(path + '/conversations').then(async list => {
      if (!active) return;
      setThreads(list);
      const id = list.find(c => c.id === conversationId && !c.workId)?.id ?? list.find(c => !c.workId)?.id ?? project.id;
      if (conversationId !== id) { select(id); return; }
      const rows = await api.get<ProjectReply[]>(path + '/replies?conversationId=' + encodeURIComponent(id));
      if (active) setReplies(rows);
    }).catch(e => { if (active) fail(e.message); });
    return () => { active = false; };
  }, [path, project, conversationId]);
  const switchThread = (id: string) => {
    const work = threads.find(c => c.id === id)?.workId;
    if (work) { go('#/works/' + work); return; }
    sessionStorage.setItem(storageKey, id);
    setReplies([]); fail(''); batch.current = ''; select(id);
  };
  const create = async () => {
    wait(true);
    try {
      const thread = await api.post<ConversationSummary>(path + '/conversations');
      switchThread(thread.id);
    } catch (e) { fail((e as Error).message); }
    finally { wait(false); }
  };
  useEffect(() => {
    if (open && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, replies.length]);
  const send = async () => {
    if (busy || !conversationId || !draft.trim()) return;
    fail(''); wait(true);
    batch.current ||= newClientId();
    try {
      const reply = await api.post<ProjectReply>(path + '/chat', {
        conversationId, text: draft.trim(), materialIds: [], batchId: batch.current, tzOffset: -new Date().getTimezoneOffset(),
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
      const job = await api.post<Job>(path + '/brief', { conversationId, brief, materialIds, proposalId });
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
      <div className="flex items-center gap-2">
        <select className="min-w-0 flex-1" aria-label="切换对话" disabled={busy} value={conversationId}
          onChange={e => switchThread(e.target.value)}>
          {threads.map(c => <option key={c.id} value={c.id}>{c.workId ? '作品 · ' : ''}{c.title}</option>)}
        </select>
        <Button variant="outline" size="sm" disabled={busy} onClick={create}>新对话</Button>
      </div>
      <div ref={log} className="thread-log" role="log">
        {!replies.length && <p>可以问我素材里有什么，或聊聊下一条片子。</p>}
        {replies.map(r => <article key={r.id}>
          <small>{when(r.createdAt)}</small>
          {(r.attachmentIds ?? r.materialIds)?.map(id => {
            const m = materials.find(item => item.id === id && item.projectId === project.id);
            return m && <Button variant="outline" size="xs" key={id} onClick={() => go('#/lib?focus=' + id)}>
              {m.filename || m.text?.slice(0, 24) || '查看素材'}</Button>;
          })}
          {r.userText && <div className="review-mine">{r.userText}</div>}
          {r.text ? <AssistantText text={r.text} /> : <small className="justify-self-end">✓ 已收到</small>}
          {!r.workId && r.brief && !replies.some(x => x.proposalId === r.id) &&
            <Button size="sm" disabled={busy}
              onClick={() => start(r.brief!, r.materialIds ?? [], r.id)}>开始制作</Button>}
          {r.workId && works.some(w => w.id === r.workId && w.projectId === project.id) &&
            <Button variant="outline" size="sm" onClick={() => go('#/works/' + r.workId)}>打开作品 →</Button>}
        </article>)}
      </div>
      <form onSubmit={e => { e.preventDefault(); void send(); }}>
        <Input aria-label="继续项目对话" placeholder="继续聊，或告诉我接下来怎么做…"
          disabled={busy} value={draft} onChange={e => { write(e.target.value); batch.current = ''; }} />
        <Button size="sm" disabled={busy || !conversationId || !draft.trim()}>{busy ? '发送中…' : '发送'}</Button>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
