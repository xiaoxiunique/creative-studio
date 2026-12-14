import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { AssistantText } from './AssistantText';
import { useState, type ReactNode } from 'react';
import type { Work } from '../../../server/types';
import { CreationRecord } from '../views/Production';
import { WorkActions } from './WorkActions';
import { go, useStudio } from '../store';
import { attachmentName } from '../meta';
import { MaterialPreview } from '../views/Materials';
import { LiveChat, SavedInterjection } from './LiveChat';
import { useConversation } from './useConversation';
import './creation-chat.css';

import { MaterialPicker } from './MaterialPicker';

export function CreationChat({ work, busy, status, send }: {
  work: Work; busy: boolean; status: ReactNode; send(data: object): Promise<boolean | undefined>;
}) {
  const [draft, write] = useState('');
  const [ids, select] = useState<string[]>([]);
  const materials = useStudio().materials;
  const { job, turns, error } = useConversation(work.id);
  return <section className="view on"><div className="page"><div className="studio-page creation">
    <header><Button variant="ghost" onClick={() => go('#/works')}>‹ 作品库</Button><h2 className="mr-auto">{work.title}</h2> <CreationRecord film={work} /><WorkActions work={work} busy={busy} /></header>
    <div className="review-mine">{work.creation?.brief || work.script}</div>
    <div className="recent-media">{work.materialIds?.map(id => {
      const m = materials.find(x => x.id === id);
      return m && <div key={id}><MaterialPreview m={m} /><small>{attachmentName(m)}</small></div>;
    })}</div>
    {turns.map((t, i) => <div key={t.seq}>
      {t.question && <AssistantText text={t.question} />}
      {t.message && (i > 0 || t.message !== work.script) && <div className="review-mine">{t.message}</div>}
      {t.reply && <div className="review-answer"><AssistantText text={t.reply} /></div>}
    </div>)}
    {error && <p role="alert">{error}</p>}
    {status}
    <LiveChat key={job?.id} job={job} />
    {!busy && <div className="composer">
      <SavedInterjection key={job?.id} id={work.id} restore={(text, ids) => { write(s => [s, text].filter(Boolean).join('\n')); select(s => [...new Set([...s, ...ids])]); }} />
      <Textarea aria-label="补充想法" value={draft} onChange={e => write(e.target.value)} placeholder="补充想法，或直接重试…" />
      <MaterialPicker projectId={work.projectId} ids={ids} change={select} exclude={work.materialIds} />
      <footer><Button onClick={() => send({ message: draft.trim() || work.script, materialIds: ids })}>
        {draft.trim() || ids.length ? '发送' : '重新制作'}</Button></footer>
    </div>}
  </div></div></section>;
}
