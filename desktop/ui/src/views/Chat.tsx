import { ArrowUp, ArrowUpLeft, Clapperboard, Paperclip, Sparkles, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { Job, Material, ProjectReply } from '../../../server/types';
import { api, newClientId } from '../api';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { when } from '../meta';
import { useStudio } from '../store';
import { upsertReply, type ChatReply, type ThreadData } from '../useConversationData';
import { AssistantText } from '../work/AssistantText';
import { MaterialPicker } from '../work/MaterialPicker';
import { ChatFiles } from './chat/ChatFiles';
import { ChatLog } from './chat/ChatLog';
import { CopyText, Message } from './chat/Message';
import { VersionCard, WorkCard } from './chat/WorkCard';
import { buildChatItems, conversationListTitle, waitingForAnswer } from './chat/timeline';
import { useChatDraft } from './chat/useChatDraft';
import './chat.css';

function messageFiles(reply: ChatReply, materials: Map<string, Material>) {
  return (reply.attachmentIds ?? (reply.proposalId ? [] : reply.materialIds ?? [])).flatMap(key => {
    const material = materials.get(key);
    return material ? [{ key, material }] : [];
  });
}

function Welcome({ hasMedia, suggest }: { hasMedia: boolean; suggest(text: string): void }) {
  const prompts = hasMedia ? ['帮我把最近的素材做成 15 秒短片', '从最近的素材里挑个选题']
    : ['我想记录今天，先拍些什么？', '帮我把一个想法写成口播稿'];
  return <div className="chat-welcome">
    <span><Sparkles size={16} />拾帧助手</span>
    <h2>{hasMedia ? '想用素材讲个什么故事？' : '今天想记录什么？'}</h2>
    {prompts.map(text => <Button key={text} variant="outline" onClick={() => suggest(text)}>
      {text}<ArrowUpLeft />
    </Button>)}
  </div>;
}

/** 围绕作品的制作轮次：归属到作品卡片下，统一为同一位助手推进这部作品。 */
function WorkTurnGroup({ reply, workTitle, showTime }: { reply: ChatReply; workTitle?: string; showTime: boolean }) {
  const { question, userText, text, createdAt } = reply;
  const hasAssistant = !!(question || text);
  return <article>
    {showTime && createdAt && <time dateTime={createdAt}>{when(createdAt)}</time>}
    {userText && <div className="chat-mine"><CopyText text={userText} />{userText}</div>}
    {hasAssistant && <div className="work-thread-group">
      {workTitle && <div className="work-thread-label"><Clapperboard size={13} /><span>{workTitle}</span></div>}
      {question && <div className="chat-answer"><AssistantText text={question} /><CopyText text={question} /></div>}
      {text && <div className="chat-answer"><AssistantText text={text} /><CopyText text={text} /></div>}
    </div>}
  </article>;
}

/** 版本交付组：把同一次修改的说明与版本卡成组，归属到对应作品下。 */
function VersionDeliveryGroup({
  workId,
  workTitle,
  versionN,
  noteReply,
  versionReply,
  showTime,
}: {
  workId: string;
  workTitle?: string;
  versionN: number;
  noteReply?: ChatReply;
  versionReply: ChatReply;
  showTime: boolean;
}) {
  const stamp = noteReply?.createdAt || versionReply.createdAt;
  const summary = noteReply?.text?.trim();
  const label = workTitle ? `${workTitle} · v${versionN}` : `v${versionN}`;
  return <article>
    {showTime && stamp && <time dateTime={stamp}>{when(stamp)}</time>}
    {noteReply?.userText && <div className="chat-mine"><CopyText text={noteReply.userText} />{noteReply.userText}</div>}
    <div className="work-thread-group">
      <div className="work-thread-label"><Clapperboard size={13} /><span>{label}</span></div>
      {summary && <div className="chat-answer"><AssistantText text={summary} /><CopyText text={summary} /></div>}
      <VersionCard workId={workId} n={versionN} />
    </div>
  </article>;
}

export function Chat() {
  const { route, chat } = useStudio();
  const id = route.view === 'chat' ? route.id : undefined;
  const focus = route.view === 'chat' ? route.focus : undefined;
  const composer = useChatDraft(id ?? '');
  if (!id) return null;
  return <section className="view on chat">
    {chat.error && <p role="alert">{chat.error.message}<Button variant="link" onClick={chat.retry}>重试</Button></p>}
    {chat.data ? <Thread key={id} id={id} focus={focus} {...chat.data} composer={composer} />
      : !chat.error && <p role="status">加载中…</p>}
  </section>;
}

function Thread({ id, focus, projectId, replies, composer }: ThreadData & {
  id: string; focus?: string; composer: ReturnType<typeof useChatDraft>;
}) {
  const { materials, conversations, works = [], jobs = {}, chat, refresh } = useStudio();
  const conversation = conversations.data?.find(c => c.id === id);
  const workById = new Map(works.map(w => [w.id, w]));
  const primaryWork = conversation?.workId ? workById.get(conversation.workId) : undefined;
  const title = conversationListTitle(conversation?.title ?? '', primaryWork);
  const items = new Map(materials.filter(m => m.projectId === projectId).map(m => [m.id, m]));
  const receipts = new Set(replies.filter(r => r.proposalId && r.workId).map(r => r.proposalId));
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { draft, edit, update, add, retry } = composer;
  const { text, files, busy, error, outgoing } = draft;
  const ids = files.flatMap(f => f.material ? [f.material.id] : []);
  const pending = replies.find(r => r.status === 'pending');
  const local = outgoing.filter(o => !replies.some(r => r.batchId === o.batchId));
  const path = '/api/projects/' + projectId;
  const timelineItems = buildChatItems(id, replies, works, jobs);
  const waiting = waitingForAnswer(id, works, jobs, local.length > 0);
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const images = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'));
      if (busy || !images.length || input.current?.closest('[inert]')) return;
      e.preventDefault();
      add(projectId, images);
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [add, busy, projectId]);

  const post = async (batchId: string, message: string, materialIds: string[]) => {
    const reply = await api.post<ChatReply>(path + '/chat', {
      conversationId: id, text: message, materialIds, batchId, tzOffset: -new Date().getTimezoneOffset(),
    });
    chat.update(data => upsertReply(data, reply));
    if (reply.jobId || materialIds.some(key => !items.has(key))) void refresh();
  };
  const send = () => composer.send(projectId, post);
  const stop = async (reply: ChatReply) => {
    chat.update(data => upsertReply(data, { ...reply, status: 'stopped' }));
    try {
      const stopped = await api.post<ChatReply>('/api/replies/' + reply.id + '/stop');
      chat.update(data => upsertReply(data, stopped));
    } catch (e) {
      update({ error: (e as Error).message });
      chat.retry();
    }
  };
  const answer = async (reply: ChatReply) => {
    chat.update(data => upsertReply(data, {
      ...reply,
      status: 'pending',
      error: undefined,
      activity: '正在想…',
      revision: (reply.revision ?? 0) + 1,
    }));
    try {
      const started = await api.post<ChatReply>('/api/replies/' + reply.id + '/answer', {
        tzOffset: -new Date().getTimezoneOffset(),
      });
      chat.update(data => upsertReply(data, started));
    } catch (e) {
      update({ error: (e as Error).message });
      chat.retry();
    }
  };
  const start = async (proposal: ProjectReply) => {
    update({ busy: 'start', error: undefined });
    try {
      await api.post<Job>(path + '/brief', {
        conversationId: id, brief: proposal.brief, materialIds: proposal.materialIds ?? [], proposalId: proposal.id,
      });
      await refresh();
    } catch (e) { update({ error: (e as Error).message }); }
    finally { update({ busy: undefined }); }
  };

  return <div className="chat-page" onDragOver={e => e.preventDefault()}
    onDrop={e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      if (!busy) add(projectId, Array.from(e.dataTransfer.files));
    }}>
    <h1>{title}</h1>
    <ChatLog focus={focus}>
      {!timelineItems.length && !local.length && <Welcome hasMedia={!!items.size} suggest={prompt => {
        edit({ text: [text, prompt].filter(Boolean).join('\n') });
        input.current?.focus();
      }} />}
      {timelineItems.map(item => {
        if (item.kind === 'turn') {
          return <WorkTurnGroup key={item.key} reply={item.reply} workTitle={workById.get(item.workId)?.title} showTime={item.showTime} />;
        }
        if (item.kind === 'versionGroup') {
          return <VersionDeliveryGroup key={item.key} workId={item.workId} workTitle={workById.get(item.workId)?.title}
            versionN={item.versionN} noteReply={item.noteReply} versionReply={item.versionReply} showTime={item.showTime} />;
        }
        if (item.kind === 'work') {
          return <article key={item.key}>
            {item.showTime && item.reply.createdAt && <time dateTime={item.reply.createdAt}>{when(item.reply.createdAt)}</time>}
            <WorkCard workId={item.workId} mode={item.progressMode} />
          </article>;
        }
        if (item.kind === 'activeProgress') {
          return <article key={item.key}><WorkCard workId={item.workId} mode="progress" /></article>;
        }
        const r = item.reply;
        const attached = messageFiles(r, items);
        return <Message key={item.key} reply={r} files={attached} showTime={item.showTime}
          started={receipts.has(r.id)} start={() => start(r)} busy={!!busy}
          answerNow={() => void answer(r)}
          retry={() => {
            if (!r.userText?.trim()) return void answer(r);
            return composer.send(projectId, post, {
              batchId: newClientId(), text: r.userText ?? '', files: attached, attachmentIds: r.attachmentIds,
            });
          }} />;
      })}
      {local.map(o => <Message key={o.batchId} files={o.files} pending={!o.failed} failed={o.failed}
        reply={{ id: o.batchId, projectId, userText: o.text, text: '', createdAt: '' }}
        retry={() => composer.send(projectId, post, o)} />)}
    </ChatLog>
    <div className="chat-compose">
      {error && <p role="alert">{error}</p>}
      {waiting && <button type="button" className="chat-waiting-bar" onClick={() => input.current?.focus()}>
        <span className="chat-waiting-dot" aria-hidden="true" />
        <b>制作助手在等你回答</b>
        <span>{waiting.question}</span>
      </button>}
      <fieldset disabled={!!busy} className="composer">
        <ChatFiles files={files} remove={item => edit({ files: files.filter(f => f !== item) })}
          retry={item => retry(projectId, item)} />
        <Textarea id="chat-input" disabled={!!busy} ref={input} autoFocus={!replies.length} aria-label="继续项目对话"
          placeholder={waiting ? '回答制作助手的问题…' : replies.length ? '继续聊，或告诉我接下来怎么做…' : '写下想法或粘贴链接…'} value={text}
          onChange={e => edit({ text: e.target.value })} onKeyDown={e => {
            if (e.metaKey && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
          }} />
        <footer>
          <input ref={picker} type="file" multiple hidden onChange={e => {
            add(projectId, Array.from(e.target.files ?? [])); e.target.value = '';
          }} />
          <Button variant="ghost" size="icon" aria-label="选择文件" onClick={() => picker.current?.click()}><Paperclip /></Button>
          <MaterialPicker projectId={projectId} ids={ids} change={next => {
            const kept = files.filter(f => !f.material || next.includes(f.material.id));
            const added = next.filter(key => !ids.includes(key)).map(key => ({ key, material: items.get(key)! }));
            edit({ files: [...kept, ...added] });
          }} />
          {pending && <Button onClick={() => stop(pending)}>停止<Square fill="currentColor" /></Button>}
          {(!pending || text.trim() || files.length > 0) && <Button title="⌘ Enter" disabled={!!busy || (!text.trim() && !files.length)} onClick={send}>
            发送<ArrowUp data-icon="inline-end" />
          </Button>}
        </footer>
      </fieldset>
    </div>
  </div>;
}
