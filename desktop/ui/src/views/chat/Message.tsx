import { Check, Copy, Film } from 'lucide-react';
import { memo, useState } from 'react';
import type { Work } from '../../../../server/types';
import { Button } from '../../components/ui/button';
import { when } from '../../meta';
import { go } from '../../store';
import type { ChatReply } from '../../useConversationData';
import { AssistantText } from '../../work/AssistantText';
import { ChatFiles } from './ChatFiles';
import type { Attachment } from './useChatDraft';

const Answer = memo(AssistantText);

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="copy-message" onClick={async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }}>{copied ? <Check size={13} /> : <Copy size={13} />}复制</button>;
}

export function Message({ reply, files, work, started, start, busy, pending, failed, retry }: {
  reply: ChatReply; files: Attachment[]; work?: Work; started?: boolean; start?(): void;
  busy?: boolean; pending?: boolean; failed?: boolean; retry?(): void;
}) {
  const { userText, text, brief, createdAt } = reply;
  const generating = reply.status === 'pending';
  const interrupted = reply.status === 'stopped' || reply.status === 'failed';
  return <article>
    {createdAt && <time dateTime={createdAt}>{when(createdAt)}</time>}
    <ChatFiles files={files} media={reply.media} inMessage={!pending && !failed} />
    {userText && <div className="chat-mine"><CopyText text={userText} />{userText}</div>}
    {text && <div className="chat-answer">{generating || interrupted
      ? <div className="chat-partial">{text}</div> : <Answer text={text} />}<CopyText text={text} /></div>}
    {(brief || (work && !reply.proposalId)) && <div className="chat-proposal">
      <Film size={18} />
      <span>{brief || work?.title}</span>
      {work ? <Button variant="outline" size="sm" onClick={() => go('#/works/' + work.id)}>打开作品 →</Button>
        : !started && <Button size="sm" disabled={busy} onClick={start}>开始制作</Button>}
    </div>}
    {(pending || generating) && <p role="status" className="chat-activity">
      {files.some(f => f.pending) ? '正在上传…' : reply.activity ?? '正在想…'}
    </p>}
    {interrupted && <div role="status" className="chat-interrupted">
      {reply.status === 'stopped' ? '已停止' : reply.error ?? '回复失败'}
      <Button variant="outline" size="sm" onClick={retry}>重试</Button>
    </div>}
    {failed && <Button className="message-retry" variant="outline" size="sm" onClick={retry}>重试</Button>}
  </article>;
}
