import { useEffect, useImperativeHandle, type Ref, useRef, useState, type ReactNode } from 'react';
import type { Conversation, ConversationTurn, ReviewPlan, Version, Work } from '../../../server/types';
import { frameAt, frameMention, type Mention } from '../../../server/reviewMentions';
import { LocalPreview } from './LocalPreview';
import { CreationHistory } from './CreationChat';
import { ReviewInput } from './ReviewInput';
import { api } from '../api';
import { fmt } from '../meta';
import './review-chat.css';

async function reviews(path: string) {
  const { turns } = await api.get<Conversation>(path);
  return turns.filter(t => t.versionN !== undefined);
}

function scope(plan: ReviewPlan) {
  if (plan.kind === 'whole') return '重做全片';
  if (plan.kind === 'shots') return '只改第 ' + plan.shots.join('、') + ' 镜' + (plan.selections.length ? '的选区' : '');
  if (plan.kind === 'segments') return '重剪第 ' + plan.shots.join('、') + ' 段';
  return '只改第 ' + plan.shot + ' 镜';
}

export function ReviewChat({ cite, position, work, version, active, at, agent, busy, pause, seek, revise, children }: {
  cite: Ref<(item: Mention) => void>; position(): number;
  work: Work; version: Version; active: number; at: number; agent: string; busy: boolean;
  pause(): void; seek(time: number): void; revise(action: string, data: object): Promise<void>; children: ReactNode;
}) {
  const path = '/api/works/' + work.id + '/conversation';
  const old = work.currentVersion !== version.n;
  const [tools, setTools] = useState(false);
  const [turns, setTurns] = useState<Conversation['turns']>([]);
  const [loading, setLoading] = useState(true);
  const creationDraft = 'creation-draft:' + work.id;
  const [draft, setDraft] = useState(() => !old && work.creation ? sessionStorage.getItem(creationDraft) || '' : '');
  useEffect(() => {
    if (!old && work.creation) sessionStorage.removeItem(creationDraft);
  }, [old, creationDraft, work.creation]);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [reference, setReference] = useState(true);
  const [pending, setPending] = useState<ConversationTurn>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    reviews(path).then(data => { if (live) setTurns(data); })
      .catch(e => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [path]);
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
    if (next.length > 2000) { setError('请缩短消息再添加引用。'); return; }
    setError(''); setDraft(next); setMentions([...mentions, item]);
    requestAnimationFrame(() => input.current?.focus());
  });
  const unit = version.motion ? '镜' : '段';
  const last = turns.at(-1);
  const plan = last?.versionN && last.versionN !== version.n ? undefined : last?.plan;
  useEffect(() => {
    if (!tools && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [pending, turns, tools, error]);

  async function dismiss() {
    if (!last) return;
    try {
      await api.post(path + '/dismiss', { seq: last.seq });
      setTurns(prev => prev.map(t => t.seq === last.seq ? { ...t, plan: undefined } : t));
    } catch (e) { setError((e as Error).message); }
  }
  async function send() {
    if (!draft.trim() || pending || busy || old || loading) return;
    pause();
    const now = position();
    const question = { versionN: version.n, message: draft.trim(), shot: !mentions.length && reference ? active + 1 : undefined, at: now,
      mentions, reply: '' };
    setPending(question); setDraft(''); setError('');
    try {
      await api.post('/api/works/' + work.id + '/chat',
        { versionN: version.n, message: question.message, shot: question.shot, at: now,
          mentions: question.shot ? [frameMention(Math.round(frameAt(now, duration) * 1000 / 30)).id] : mentions.map(m => m.id) });
      setMentions([]);
      await reviews(path).then(setTurns).catch(() => setError('对话已保存，请重新打开作品查看。'));
    } catch (e) {
      setError((e as Error).message); setDraft(question.message);
      if (question.shot) seek(question.at);
    } finally { setPending(undefined); }
  }
  function apply(p: ReviewPlan) {
    pause();
    const { segments } = version.edit;
    const m = version.motion;
    if (p.kind === 'whole' && m) {
      const originals = segments.flatMap(s => s.original ?? []);
      return revise('motion', { direction: p.instruction, script: work.script, voice: m.voice, images: m.images,
        opening: originals.filter(c => c.sentence == null), inserts: originals.filter(c => c.sentence != null) });
    }
  }

  return <aside className="review-rail" onFocus={pause}>
    <header><strong><span>✦</span> {tools ? '调整与批注' : work.creation ? '创作对话' : '审片对话'}</strong>
      <button onClick={() => setTools(!tools)}>{tools ? '‹ 回到对话' : '调整与批注 ›'}</button>
    </header>
    <div className="insp" hidden={!tools}>{children}</div>
    <div className="review-thread" hidden={tools}>
      <div className="review-log" ref={log} role="log" aria-label="审片对话">
        {work.creation && <div className="creation-history"><CreationHistory work={work} complete /></div>}
        {loading && <small role="status">正在读取对话…</small>}
        {!loading && !error && !work.creation && !turns.length && !pending && <div className="review-welcome">
          <h3>{old ? '这条作品还没有对话' : '想聊聊这条片子吗？'}</h3>
          {!old && <>
            <p>默认会带上当前画面。你也可以框选细节、拖选时间段，或用 @ 对比多个镜头。局部修改先预览，满意再保存。</p>
            {['开头能留住观众吗？', '哪几处节奏可以再快一点？', '我想让结尾更有余味'].map(q =>
              <button key={q} onClick={() => { setDraft(draft ? (draft + '\n' + q).slice(0, 2000) : q); input.current?.focus(); }}>{q}<span>↗</span></button>)}
          </>}
        </div>}
        {(pending ? [...turns, pending] : turns).map((turn, i) => <div className="review-turn" key={i}>
          <div className="review-mine">
            {!turn.shot && turn.versionN !== version.n && <small>来自 v{turn.versionN} 　</small>}
            {turn.shot && <button disabled={turn.versionN !== version.n || turn.at == null}
              onClick={() => seek(turn.at!)}>{turn.versionN !== version.n ? 'v' + turn.versionN + ' · ' : '▶　'}
              第 {turn.shot} {unit}{turn.at != null && ' · ' + turn.at.toFixed(2) + ' 秒'}</button>}
            {!turn.shot && turn.mentions?.map((m, j) => <button key={j} disabled={turn.versionN !== version.n || m.at == null}
              onClick={() => seek(m.at!)} title={'detail' in m ? m.detail : undefined}>
              {m.at != null && turn.versionN === version.n && '▶　'}{m.name}{m.at != null && ' · ' + fmt(m.at)}</button>)}
            {turn.message}
          </div>
          <div className="review-answer"><span aria-hidden="true">✦</span>
            {turn.reply || <small role="status">正在思考…</small>}
          </div>
        </div>)}
        {plan && last && !pending && !error && !old && <div className="review-plan">
          <strong>{scope(plan)}</strong>
          {(plan.kind === 'shot' || plan.kind === 'shots') && plan.referenceFrame !== undefined && <small> · 参考 {(plan.referenceFrame / 30).toFixed(2)} 秒画面</small>}
          <p>{plan.instruction}</p>
          <small>{plan.kind === 'whole' ? '保留脚本，重新制作画面和声音，其他镜头也可能变化。' +
            (version.motion && !['none', 'mac', 'meijia', 'sinji'].includes(version.motion.voice) ? '沿用原配音服务，在线合成可能产生费用。' : '')
            : plan.kind === 'segments' ? '口播按选区涉及的整段重剪，不做框内替换。'
              : '保留时长、台词和声音，其他镜头不变。'}</small>
          {plan.kind === 'shots' && plan.selections.length > 0 && <p><small>
            {plan.selections.some(s => s.startsWith('range:')) ? '只改选中时间，' : '按整镜时长修改，'}
            有框选的镜头只改框内。</small></p>}
          {plan.kind !== 'whole' ? <LocalPreview id={work.id} version={version} plan={plan} busy={busy} pause={pause}
            dismiss={dismiss} /> :
          <div><button disabled={busy} onClick={dismiss}>暂不改</button>
            <button className="btn sm" disabled={busy} onClick={() => apply(plan)}>确认制作新版</button></div>}
        </div>}
        {error && <p role="alert">{error}</p>}
      </div>
      {old ? <p className="review-readonly">历史版本 · 只读</p> :
        <form className="review-compose" onSubmit={e => { e.preventDefault(); send(); }}>
          {!mentions.length && <button type="button" className="review-ref" aria-pressed={reference} disabled={!!pending}
            onClick={() => setReference(!reference)}>{reference ? '第 ' + (active + 1) + ' ' + unit + ' · 当前帧 ' + (frameAt(at, duration) / 30).toFixed(2) + 's　×' : '＋ 引用当前' + (version.motion ? '镜头' : '片段')}</button>}
          <ReviewInput workId={work.id} version={version} at={at} input={input} draft={draft} change={setDraft}
            mentions={mentions} select={setMentions} pending={!!pending} send={send} />
          <footer><small title={agent}>{agent}</small>
            <button aria-label="发送消息" title="回车发送，Shift + 回车换行" disabled={!draft.trim() || !!pending || busy || loading}>↑</button>
          </footer>
        </form>}
    </div>
  </aside>;
}
