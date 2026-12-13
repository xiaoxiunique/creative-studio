import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import type { Creation, Job, Ratio, Work } from '../../../server/types';
import { useVoiceCatalog } from './useVoiceCatalog';
import { VoicePicker } from './VoicePicker';
import { videoInput, type CreationControls } from './videoInput';
import { api, fileUrl } from '../api';
import { Sheet } from '../shell/Sheet';
import { go, useStudio } from '../store';
import { CreationRecord } from '../views/Production';
import { DraftPreview } from './DraftPreview';
import './creation-chat.css';

function Answer({ children }: { children: ReactNode }) {
  return <div className="creation-answer"><span aria-hidden="true">✦</span><div>{children}</div></div>;
}

function Brief({ brief, images, onPreview }: { brief: string; images: string[]; onPreview?(): void }) {
  const [preview, setPreview] = useState('');
  const close = () => setPreview('');
  return <div className="review-mine">
    {brief}
    {images.length > 0 && <div className="brief-photos">{images.map((id, i) => {
      const src = fileUrl('/api/materials/' + id + '/file');
      return <button key={id} aria-label={'查看参考图 ' + (i + 1)} onClick={() => { onPreview?.(); setPreview(src); }}>
        <img src={src} alt={'参考图 ' + (i + 1)} />
      </button>;
    })}</div>}
    {preview && <Sheet label="参考图" onClose={close}>
      <img className="brief-preview" src={preview} alt="参考图大图" />
      <footer><button className="btn sm" onClick={close}>关闭大图</button></footer>
    </Sheet>}
  </div>;
}

export function WaitingChat({ brief, images, draft, write }: { brief: string; images: string[]; draft: string; write(text: string): void }) {
  return <section className="view on creation-chat">
    <header>✦　创作对话</header>
    <div className="creation-scroll"><div className="creation-thread">
      <Brief brief={brief} images={images} />
      <Answer><span role="status"><i className="spin" /> 正在构思脚本和画面…</span></Answer>
    </div></div>
    <div className="creation-input">
      <textarea rows={2} value={draft} maxLength={2000} onChange={e => write(e.target.value)}
        placeholder="可以先写下补充想法，脚本完成后继续聊…" aria-label="补充创作想法" />
      <button disabled aria-label="等待脚本完成">↑</button>
    </div>
  </section>;
}

function useBriefImages(work: Work) {
  const { topics, materials } = useStudio();
  const ids = topics.find(t => t.id === work.topicId)?.materialIds ?? [];
  return ids.filter(id => materials.some(m => m.id === id && m.projectId === work.projectId && m.file &&
    (m.kind === 'photo' || m.kind === 'screenshot')));
}

export function CreationHistory({ work, complete = false, onPreview }: { work: Work; complete?: boolean; onPreview?(): void }) {
  const creation = work.creation!;
  const { ratio, music, voice } = creation.options;
  return <>
    <Brief brief={creation.brief} images={useBriefImages(work)} onPreview={onPreview} />
    {creation.turns.length > 0 && <Answer>初稿写好了，可以继续调整脚本、画面和声音。</Answer>}
    {creation.turns.map((t,i) => <div key={i}>
      <div className="review-mine">{t.message}</div>
      <Answer>{t.reply}</Answer>
    </div>)}
    {complete && <Answer>
      <strong>视频已做好，看看这版怎么样？</strong>
      <p>{ratio} · {music ? '有配乐' : '无配乐'} · {voice === 'none' ? '无配音' : '有配音'}</p>
      <details><summary>查看脚本</summary>{work.script}</details>
    </Answer>}
  </>;
}

const ratios: Ratio[] = ['9:16', '16:9', '1:1'];
export function CreationChat({ work, busy, making, status, job, start, advanced }: {
  work: Work; busy: boolean; making: boolean; status: ReactNode; job?: Job;
  start(input: object): void; advanced(controls: CreationControls): ReactNode;
}) {
  const { refresh } = useStudio();
  const { catalog, error: voiceError } = useVoiceCatalog();
  const images = useBriefImages(work);
  const [options, setOptions] = useState<CreationControls['value']>(() => ({
    ...work.creation!.options, images, originals: [],
  }));
  const [script, setScript] = useState(work.script);
  if (script !== work.script) {
    setScript(work.script);
    setOptions({ ...options, originals: options.originals.filter(c => c.sentence == null) });
  }
  const [more, setMore] = useState(false);
  const [seconds, setSeconds] = useState(() => sessionStorage.getItem('auto-film') === work.id && !busy ? 5 : 0);
  const [sending, setSending] = useState('');
  const [error, setError] = useState('');
  const key = 'creation-draft:' + work.id;
  const [message, setMessage] = useState(() => sessionStorage.getItem(key) || '');
  const stream = useRef<HTMLDivElement>(null);
  const stop = () => setSeconds(0);
  const submit = () => {
    stop();
    if (!busy && !sending) start(videoInput(options, work.script));
  };
  const tick = useEffectEvent(() => {
    if (seconds === 1) submit();
    else if (seconds > 1) setSeconds(seconds - 1);
  });
  useEffect(() => {
    sessionStorage.removeItem('auto-film');
    if (!seconds || busy) return;
    const timer = setTimeout(tick, 1000);
    return () => clearTimeout(timer);
  }, [seconds, busy]);
  useEffect(() => {
    const el = stream.current;
    if (el && !more) el.scrollTop = el.scrollHeight;
  }, [work.creation!.turns.length, sending, making, more, error]);
  function change(patch: Partial<typeof options>) {
    stop(); setOptions(prev => ({ ...prev, ...patch }));
  }
  function write(value: string) {
    stop(); setMessage(value); sessionStorage.setItem(key, value);
  }
  async function send() {
    if (!message.trim() || sending) return;
    setSending(message); setError(''); write('');
    try {
      const { ratio, music, voice, direction } = options;
      const creation = await api.post<Creation>('/api/works/' + work.id + '/creation-chat', { message, options: { ratio, music, voice, direction } });
      change(creation.options);
      await refresh();
    } catch (e) { write(message); setError((e as Error).message); }
    finally { setSending(''); }
  }
  return <section className="view on creation-chat">
    <header onPointerDownCapture={stop}><button onClick={() => go('#/ws')}>‹ 创作空间</button><strong>{work.title}</strong>
      <CreationRecord film={work} /></header>
    <div className="creation-scroll" ref={stream}><div className="creation-thread" role="log">
      <CreationHistory work={work} onPreview={stop} />
      {sending && <><div className="review-mine">{sending}</div><Answer><i className="spin" /> 正在思考…</Answer></>}
      {making ? <Answer>
        <strong>正在把脚本做成视频。</strong>
        <p>{options.ratio} · {options.music ? '有配乐' : '无配乐'} · {options.voice === 'none' ? '无配音' : '有配音'}</p>
        {status}
        {job?.preview?.shots.length ? <DraftPreview job={job} script={work.script} /> :
          <details><summary>查看脚本</summary>{work.script}</details>}
      </Answer> : !sending && <Answer>
        <strong>{work.creation!.turns.length ? '按这个方案制作吗？' : '脚本写好了。先看看这几个选择。'}</strong>
        <div className="creation-setup" onPointerDownCapture={stop} onKeyDownCapture={stop}>
          <fieldset disabled={busy}>
            <div><span>视频比例</span>{ratios.map((r,i) => <button key={r} aria-pressed={options.ratio === r}
              onClick={() => change({ ratio: r })}><i style={{ aspectRatio: r.replace(':','/') }} />{['竖屏','横屏','方形'][i]} {r}</button>)}</div>
            <div><span>背景音乐</span>{[true,false].map(on => <button key={String(on)} aria-pressed={options.music === on}
              onClick={() => change({ music: on })}>{on ? '自动配乐' : '不加音乐'}</button>)}</div>
            <div><span>配音</span>{catalog
              ? <VoicePicker catalog={catalog} voice={options.voice} change={voice => change({ voice })} pause={stop} />
              : voiceError || '正在读取音色…'}</div>
          </fieldset>
          {options.direction && !more && <p>{options.direction}</p>}
          {!more && !!(options.images.length || options.originals.length) && <p>
            参考图 {options.images.length} 张 · 指定画面 {options.originals.length} 处
          </p>}
          <footer>
            <button disabled={busy} onClick={() => setMore(!more)}>{more ? '收起设置 ↑' : '查看脚本与素材 ↓'}</button>
            {!!seconds && <button className="creation-clock" onClick={stop} aria-label="暂停自动制作">
              <i style={{ background: 'conic-gradient(var(--accent) ' + seconds * 20 + '%, #eee 0)' }} />
              {seconds} 秒后自动制作 · 暂停</button>}
            {!more && <button className="btn sm" disabled={busy} onClick={submit}>立即制作</button>}
          </footer>
          {more && <div className="script-page">{advanced({ value: options, change, submit })}</div>}
        </div>
        {status}
      </Answer>}
      {error && <p role="alert">{error}</p>}
    </div></div>
    <form className="creation-input" onSubmit={e => { e.preventDefault(); send(); }}>
      <textarea rows={2} value={message} disabled={!!sending} aria-label="继续创作对话" maxLength={2000}
        onFocus={stop} onChange={e => write(e.target.value)}
        placeholder={making ? '制作中可以继续聊，修改等看过成片再定…' : '继续说说你的想法，比如「开头直接抛个问题」…'}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
        }} />
      <button aria-label="发送消息" disabled={!message.trim() || !!sending}>↑</button>
    </form>
  </section>;
}
