import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs';
import { Button } from '../components/ui/button';
import { AssistantText } from './AssistantText';
import { useEffect, useImperativeHandle, type Ref, useRef, useState, type ReactNode } from 'react';
import type { ConversationTurn, Version, Work } from '../../../server/types';
import { frameMs, frameMention, type Mention } from '../../../server/reviewMentions';
import { EditNotes } from './EditNotes';
import { MaterialPicker } from './MaterialPicker';
import { ReviewInput } from './ReviewInput';
import { LiveChat, SavedInterjection } from './LiveChat';
import { useConversation } from './useConversation';
import { fmt } from '../meta';
import './review-chat.css';

export function ReviewChat({ cite, position, work, version, active, at, agent, busy, pause, seek, revise, children }: {
  cite: Ref<(item: Mention) => void>; position(): number;
  work: Work; version: Version; active: number; at: number; agent: string; busy: boolean;
  pause(): void; seek(time: number): void; revise(action: string, data: object): Promise<boolean | undefined>; children: ReactNode;
}) {
  const { job, turns, error, setError, loading } = useConversation(work.id);
  const old = work.currentVersion !== version.n;
  const [tools, setTools] = useState(false);
  const [draft, setDraft] = useState('');
  const [materialIds, select] = useState<string[]>([]);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [reference, setReference] = useState(true);
  const [pending, setPending] = useState<ConversationTurn>();
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const duration = version.edit.segments.reduce((n,s) => n + s.src.end - s.src.start, 0);
  useImperativeHandle(cite, () => (item: Mention) => {
    setTools(false);
    if (pending) return;
    if (mentions.some(m => m.id === item.id)) { input.current?.focus(); return; }
    if (mentions.length >= 6) { setError('每次最多引用 6 项，请先移除一项。'); return; }
    if (item.kind === 'region' && mentions.some(m => m.name === item.name)) {
      const suffix = [2, 3, 4, 5, 6].find(n => !mentions.some(m => m.name === item.name + '·' + n));
      item = { ...item, name: item.name + '·' + suffix };
    }
    const next = draft.replace(/[@＠]$/, '') + '@' + item.name + ' ';
    setError(''); setDraft(next); setMentions([...mentions, item]);
    requestAnimationFrame(() => input.current?.focus());
  });
  const unit = version.motion ? '镜' : '段';
  const stage = job?.log.at(-1);
  useEffect(() => {
    if (!tools && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [pending, turns, tools, error, stage]);

  async function send() {
    if (!draft.trim() || pending || busy || old || loading) return;
    pause();
    const now = position();
    const question = { versionN: version.n, message: draft.trim(), shot: !mentions.length && reference ? active + 1 : undefined, at: now,
      mentions, materialIds, reply: '' };
    setPending(question); setDraft(''); setError('');
    try {
      const ok = await revise('chat', { message: question.message, shot: question.shot, at: question.shot ? now : undefined, materialIds,
        mentions: question.shot ? [frameMention(frameMs(now, duration)).id] : mentions.map(m => m.id) });
      if (!ok) { setDraft(question.message); return; }
      select([]);
      setMentions([]);
    } catch (e) {
      setError((e as Error).message); setDraft(question.message);
      if (question.shot) seek(question.at);
    } finally { setPending(undefined); }
  }
  return <Tabs asChild value={tools ? 'notes' : 'chat'} onValueChange={value => setTools(value === 'notes')}>
    <aside className="review-rail" onFocus={pause}>
      <TabsList className="mx-4 mt-4 w-auto" aria-label="审片工具">
        <TabsTrigger value="chat">创作对话</TabsTrigger>
        <TabsTrigger value="notes">批注</TabsTrigger>
      </TabsList>
      <TabsContent value="notes" forceMount className="insp">{children}</TabsContent>
      <TabsContent value="chat" forceMount className="review-thread">
        <div className="review-log" ref={log} role="log" aria-label="审片对话">
          {loading && <small role="status">正在读取对话…</small>}
          {!loading && !error && !work.creation && !turns.length && !pending && <div className="review-welcome">
            <h3>{old ? '这条作品还没有对话' : '想聊聊这条片子吗？'}</h3>
            {!old && <>
              <p>框选细节、拖选时间段，或用 @ 引用片段。可以先讨论，再决定是否制作新版。</p>
            </>}
          </div>}
          {(pending ? [...turns, pending] : turns).map((turn, i) => <div className="review-turn" key={i}>
            {turn.question && <AssistantText text={turn.question} />}
            {turn.message && <div className="review-mine">
              {!turn.shot && turn.versionN && turn.versionN !== version.n && <small>来自 v{turn.versionN} 　</small>}
              {turn.shot && <button disabled={turn.versionN !== version.n || turn.at == null}
                onClick={() => seek(turn.at!)}>{turn.versionN !== version.n ? 'v' + turn.versionN + ' · ' : '▶　'}
                第 {turn.shot} {unit}{turn.at != null && ' · ' + turn.at.toFixed(2) + ' 秒'}</button>}
              {!turn.shot && turn.mentions?.map((m, j) => <button key={j} disabled={turn.versionN !== version.n || m.at == null}
                onClick={() => seek(m.at!)} title={'detail' in m ? m.detail : undefined}>
                {m.at != null && turn.versionN === version.n && '▶　'}{m.name}{m.at != null && ' · ' + fmt(m.at)}</button>)}
              {!!turn.materialIds?.length && <small>附带 {turn.materialIds.length} 份素材　</small>}
              {turn.message}
            </div>}
            {(turn.reply || turn === pending) && <div className="review-answer"><span aria-hidden="true">✦</span>
              {turn.reply ? <AssistantText text={turn.reply} /> : <small role="status">正在处理…</small>}
            </div>}
          </div>)}
          <EditNotes version={version} seek={seek} />
          <LiveChat key={job?.id} job={job} />
          {error && <p role="alert">{error}</p>}
        </div>
        {job?.status === 'running' && job.videoAction ? null : old ? <p className="review-readonly">历史版本 · 只读</p> :
          <form className="review-compose" onSubmit={e => { e.preventDefault(); send(); }}>
            {!mentions.length && <button type="button" className="review-ref" aria-pressed={reference} disabled={!!pending}
              onClick={() => setReference(!reference)}>{reference ? '第 ' + (active + 1) + ' ' + unit + ' · 当前帧 ' + at.toFixed(2) + 's　×' : '＋ 引用当前' + (version.motion ? '镜头' : '片段')}</button>}
            <SavedInterjection key={job?.id} id={work.id} restore={(text, ids) => { setDraft(s => [s, text].filter(Boolean).join('\n')); select(s => [...new Set([...s, ...ids])]); }} />
            <MaterialPicker projectId={work.projectId} ids={materialIds} change={select} exclude={version.materialIds ?? work.materialIds} />
            <ReviewInput workId={work.id} version={version} at={at} input={input} draft={draft} change={setDraft}
              mentions={mentions} select={setMentions} pending={!!pending} send={send} />
            <footer><small title={agent}>回车发送 · Shift + 回车换行</small>
                <Button size="icon" aria-label="发送消息" title="回车发送，Shift + 回车换行" disabled={!draft.trim() || !!pending || busy || loading}>↑</Button>
            </footer>
          </form>}
      </TabsContent>
    </aside>
  </Tabs>;
}
