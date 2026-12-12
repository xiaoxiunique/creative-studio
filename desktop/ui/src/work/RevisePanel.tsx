import { useState } from 'react';
import type { AgentChoice, AgentId, Segment } from '../../../server/types';
import { AGENT_NAME } from '../meta';
import type { AgentInfo } from '../views/Settings';
import type { Shot } from './timeline';

export function RevisePanel({ shot, agents, choice, setChoice, initial, revise, manual }: {
  shot: Shot; agents: AgentInfo[] | null; choice: AgentChoice; setChoice(a: AgentChoice): void; initial: string;
  revise(text: string): void; manual(s: Partial<Segment>): void;
}) {
  const [text, setText] = useState(initial);
  const [hand, setHand] = useState(false);
  const [caption, setCaption] = useState(shot.caption);
  const [src, setSrc] = useState(shot.src);
  const models = agents?.find(a => a.id === choice.agent)?.models ?? [];
  const valid = src.start >= 0 && src.end > src.start && shot.overlays.every(o => o.to <= src.end - src.start + .01);
  return <>
    <div className="pt">{hand ? '手动微调' : '这段哪里不对？'}<button className="r btn ghost xs" onClick={() => setHand(!hand)}>{hand ? '让助手改' : '自己改'}</button></div>
    {hand ? <>
      <textarea aria-label="字幕" value={caption} onChange={e => setCaption(e.target.value)} />
      {(['start', 'end'] as const).map(k => <div className="nudge" key={k}>
        <span className="l">{k === 'start' ? '起点' : '终点'}</span><b>{src[k].toFixed(2)}s</b>
        {[-.1, .1].map(d => <button key={d} onClick={() => setSrc({ ...src, [k]: +(src[k] + d).toFixed(3) })}>{d > 0 && '+'}{d}</button>)}
      </div>)}
      {!valid && <p className="pd">请检查起止时间，保留完整的插入画面。</p>}
      <button className="btn sm go2" disabled={!valid || (caption === shot.caption && src === shot.src)}
        onClick={() => manual({ id: shot.id, caption, src })}>就这样，生成新版</button>
    </> : <>
      <div className="fb-chips">{['这里不像我', '太像广告了', '太长了', '换个画面'].map(chip =>
        <button key={chip} className={text === chip ? 'on' : ''} onClick={() => setText(chip)}>{chip}</button>)}</div>
      <textarea placeholder="说说你想怎么改…" aria-label="修改意见" value={text} onChange={e => setText(e.target.value)} />
      <div className="pick">
        <div><label htmlFor="maker">交给谁</label><select id="maker" value={choice.agent} onChange={e => setChoice({ agent: e.target.value as AgentId })}>
          {(['claude', 'codex', 'bp'] as const).map(a => <option key={a} value={a}>{AGENT_NAME[a]}</option>)}</select></div>
        <div><label htmlFor="model">模型</label><select id="model" value={choice.model ?? ''} onChange={e => setChoice({ ...choice, model: e.target.value || undefined })}>
          <option value="">默认模型</option>{[...new Set(choice.model ? [choice.model, ...models] : models)].map(m => <option key={m}>{m}</option>)}</select></div>
      </div>
      <button className="btn sm go2" disabled={!text.trim()} onClick={() => revise(text.trim())}>只重做这一段</button>
    </>}
  </>;
}
