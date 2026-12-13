import { AssistantText } from './AssistantText';
import { useState, type ReactNode } from 'react';
import type { Work } from '../../../server/types';
import { CreationRecord } from '../views/Production';
import { WorkActions } from './WorkActions';
import { go, useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';
import { LiveChat } from './LiveChat';
import { useConversation } from './useConversation';
import './creation-chat.css';

export function MaterialPicker({ projectId, ids, change, exclude }: {
  projectId: string; ids: string[]; change(ids: string[]): void; exclude?: string[];
}) {
  const items = useStudio().materials.filter(m => m.projectId === projectId && !exclude?.includes(m.id));
  if (!items.length) return null;
  return <details className="film-picker">
    <summary>＋ 添加素材{ids.length ? ' · 已选 ' + ids.length + ' 份' : ''}</summary>
    <div>{items.map(m => {
      const n = ids.indexOf(m.id);
      return <button key={m.id} title={m.filename ?? m.text ?? m.capturedAt} aria-label={m.filename ?? m.text ?? m.capturedAt} type="button" aria-pressed={n >= 0}
        onClick={() => change(n < 0 ? [...ids, m.id] : ids.filter(id => id !== m.id))}>
        <MaterialPreview m={m} />
        {n >= 0 && <b>{n + 1}</b>}
      </button>;
    })}</div>
  </details>;
}

export function CreationChat({ work, busy, status, send }: {
  work: Work; busy: boolean; status: ReactNode; send(data: object): Promise<boolean | undefined>;
}) {
  const [draft, write] = useState('');
  const [ids, select] = useState<string[]>([]);
  const materials = useStudio().materials;
  const { job, turns, error } = useConversation(work.id);
  return <section className="view on"><div className="page"><div className="studio-page">
    <header><button onClick={() => go('#/works')}>‹ 作品库</button>创作对话 <CreationRecord film={work} /><WorkActions work={work} busy={busy} /></header>
    <div className="review-mine">{work.creation?.brief || work.script}</div>
    <div className="recent-media">{work.materialIds?.map(id => {
      const m = materials.find(x => x.id === id);
      return m && <div key={id}><MaterialPreview m={m} /></div>;
    })}</div>
    {turns.map((t, i) => <div key={t.seq}>
      {t.question && <AssistantText text={t.question} />}
      {(i > 0 || t.message !== work.script) && <div className="review-mine">{t.message}</div>}
      {t.reply && <div className="review-answer"><AssistantText text={t.reply} /></div>}
    </div>)}
    {error && <p role="alert">{error}</p>}
    {status}
    <LiveChat job={job} />
    {!busy && <div className="composer">
      <textarea value={draft} onChange={e => write(e.target.value)} maxLength={2000} placeholder="补充想法，或直接重试…" />
      <MaterialPicker projectId={work.projectId} ids={ids} change={select} exclude={work.materialIds} />
      <footer><button className="btn" onClick={() => send({ message: draft.trim() || work.script, materialIds: ids })}>
        {draft.trim() || ids.length ? '发送' : '重新制作'}</button></footer>
    </div>}
  </div></div></section>;
}
