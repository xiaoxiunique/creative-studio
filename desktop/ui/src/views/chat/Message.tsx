import { Check, Copy, Film, Quote } from 'lucide-react';
import { memo, useState } from 'react';
import { Button } from '../../components/ui/button';
import { when } from '../../meta';
import type { ChatReply } from '../../useConversationData';
import { AssistantText } from '../../work/AssistantText';
import { ChatFiles } from './ChatFiles';
import type { Attachment } from './useChatDraft';

import { isForwardAck } from './timeline';

const Answer = memo(AssistantText);

export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="copy-message" onClick={async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }}>{copied ? <Check size={13} /> : <Copy size={13} />}复制</button>;
}

export function Message({ reply, files, showTime = false, start, started, busy, pending, failed, retry, answerNow }: {
  reply: ChatReply; files: Attachment[]; showTime?: boolean; start?(): void; started?: boolean;
  busy?: boolean; pending?: boolean; failed?: boolean; retry?(): void; answerNow?(): void;
}) {
  const { userText, text, brief, createdAt } = reply;
  const generating = reply.status === 'pending';
  const interrupted = reply.status === 'stopped' || reply.status === 'failed';
  const answer = isForwardAck(reply) ? '' : text;
  const isSilent = !pending && !failed && !generating && !interrupted
    && !reply.entry && !answer && !brief && !reply.workId && !reply.script
    && !isForwardAck(reply) && (files.length > 0 || !!userText);
  return <article>
    {showTime && createdAt && <time dateTime={createdAt}>{when(createdAt)}</time>}
    <ChatFiles files={files} media={reply.media} inMessage={!pending && !failed} />
    {userText && <div className="chat-mine"><CopyText text={userText} />{userText}</div>}
    {isSilent && <div className="chat-silent-row">
      <Check size={13} aria-hidden="true" />
      {answerNow && <button type="button" className="chat-ask-reply" disabled={busy} onClick={answerNow}>让助手回复</button>}
    </div>}
    {answer && <div className="chat-answer">{generating || interrupted
      ? <div className="chat-partial">{answer}</div> : <Answer text={answer} />}<CopyText text={answer} /></div>}
    {reply.script && !generating && <ScriptCard script={reply.script} />}
    {brief && !started && !reply.workId && <div className="chat-proposal">
      <Film size={18} />
      <span>{brief}</span>
      <Button size="sm" disabled={busy} onClick={start}>开始制作</Button>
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

// 和手机一样按每秒约 4 个字估念稿时长。
function readTime(script: string) {
  const seconds = Math.max(1, Math.floor(([...script].length + 3) / 4));
  return seconds < 60 ? `约 ${seconds} 秒` : `约 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function ScriptCard({ script }: { script: string }) {
  return <section className="chat-script" aria-label="口播稿">
    <header><Quote size={14} aria-hidden="true" /><b>口播稿</b><span>{readTime(script)}</span><CopyText text={script} /></header>
    <p>{script}</p>
  </section>;
}
