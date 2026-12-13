import { useState } from 'react';
import { api } from '../api';
import { AGENT_NAME, DEST_LABEL, TYPE_COLOR, TYPE_LABEL } from '../meta';
import { go, useStudio } from '../store';
import { AgentGuide, AgentPicker } from './AgentPicker';
import { PROJECT_TYPES, type AgentChoice, type AgentId, type Project, type ProjectType } from '../../../server/types';
import { NP_EXAMPLES, planCredit, planFromSentence, useAgents, type Draft } from './projectPlanning';
import { PairingBox } from './Settings';
import { uploadFiles } from './uploadFiles';

const SOURCES = ['照片', '视频', '录音', '文字和链接'];

export function Onboarding({ onCreate }: { onCreate(): void }) {
  const s = useStudio();
  const [step, setStep] = useState(1);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<'agent' | 'manual' | 'create' | null>(null);
  const busy = pending !== null;
  const [err, setErr] = useState('');
  const [proj, setProj] = useState<Draft | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<ProjectType>('general');
  const [selection, setSelection] = useState<AgentChoice | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const agents = useAgents();
  const choice = selection ?? { agent: agents?.find(a => a.loggedIn)?.id ?? 'claude' };
  const { agent } = choice;

  const [files, setFiles] = useState<File[]>([]);
  const recognize = async (manual = false) => {
    setPending(manual ? 'manual' : 'agent'); setErr('');
    try {
      setSelection(choice);
      const p = await planFromSentence(text.trim(), choice, manual ? 'general' : undefined);
      setProj(p); setName(p.name); setType(p.type); setSources(p.settings.sources);
    } catch (e) { setErr((e as Error).message); } finally { setPending(null); }
  };
  const finish = async () => {
    if (!proj || busy) return;
    setPending('create');
    try {
      const defaults = type === proj.type ? {} : { triggers: undefined };
      const settings = { ...proj.settings, ...defaults, sources, production: choice };
      const p = await api.post<Project>('/api/projects/confirm', { name: name.trim(), type, settings });
      s.setCurrent(p.id); go('#/ws');
      if (files.length) await uploadFiles(files, p.id).catch(() => s.toast('请在素材库重新添加文件'));
      await s.refresh();
    } catch (e) { s.toast((e as Error).message); } finally { setPending(null); }
  };
  const back = () => setStep(Math.max(1, step - 1));
  const dots = <div className="dots">{[1, 2, 3, 4, 5, 6].map((i) => <i key={i} className={i === step ? 'on' : i < step ? 'done' : ''} />)}</div>;

  return <section className="screen on" id="s-onb" style={{ alignItems: 'center', justifyContent: 'center' }}>
    <div className="obtop">{step > 1 && <button className="back" disabled={busy} onClick={back}>‹ 上一步</button>}{dots}</div>
    {step === 1 && <div className="ob">
      <div className="brand"><div className="logo"><i /></div></div>
      <h1>拾帧</h1><p className="lead">你想让谁看到什么？<br />从一句话开始，搭好你的第一个创作项目。</p>
      <AgentGuide agents={agents} />
      <div className="foot"><button className="btn" onClick={() => setStep(2)}>一句话开始</button><button className="btn ghost" onClick={onCreate}>从模板开始</button>
        {s.freeplay && <button className="btn ghost" onClick={() => { s.setCurrent(s.freeplay!.id); go('#/ws'); }}>✦ 路人模式</button>}</div>
    </div>}

    {step === 2 && <div className="ob">
      <h1>你想做什么？</h1><p className="lead">说说你的想法。下面只是例子，不用选，也不用先定风格。</p>
      <textarea id="obT" value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setProj(null); setErr(''); }} placeholder="描述想做的视频，可以说说手边的素材和想达到的效果" />
      <div className="obex">{NP_EXAMPLES.map(({ label, text }) => <button key={label} disabled={busy} onClick={() => { setText(text); setProj(null); setErr(''); }}>
        <div className="picon" style={{ background: TYPE_COLOR.general }}>{label[0]}</div><div><div className="tl">{label}</div><div className="tx">{text}</div></div></button>)}</div>
      {!proj && <div className="plan-row">生成方案<AgentPicker agents={agents} choice={choice} disabled={busy}
        onChange={next => { setSelection(next); setErr(''); }} /></div>}
      {proj && <div className="recog"><div className="rl">{planCredit(proj)}</div><div className="rr">
        <label>项目名</label><input value={name} onChange={(e) => setName(e.target.value)} />
        <label>类型</label><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><select value={type} onChange={(e) => { setType(e.target.value as ProjectType); }}>
          {PROJECT_TYPES.map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}</select><span className="muted" style={{ fontSize: 12 }}>用于整理项目，不限制创作方式</span></div>
      </div></div>}
      <div className="foot">
        {proj ? <button className="btn" disabled={!name.trim()} onClick={() => setStep(3)}>下一步</button>
          : <button className="btn" aria-busy={pending === 'agent'} disabled={!text.trim() || busy || !agents?.some(a => a.id === agent && a.loggedIn)} onClick={() => recognize()}>
            {pending === 'agent' ? '正在整理方案…' : `让 ${AGENT_NAME[agent]} 生成方案`}
          </button>}
        {proj && <button className="btn ghost" onClick={() => setProj(null)}>重新选择</button>}
        {!proj && <button className="btn ghost" aria-busy={pending === 'manual'} disabled={!text.trim() || busy} onClick={() => recognize(true)}>自己设置</button>}</div>
      {err && <p role="alert" className="lead">没能整理出方案，可以先自己设置。{err.slice(0, 110)}</p>}
    </div>}

    {step === 3 && <div className="ob">
      <h1>后续制作交给谁？</h1><p className="lead">选题和视频制作默认用这里的设置。换助手或模型不会改动刚才的方案。</p>
      <div className="agl">{(agents ?? (['claude', 'codex', 'bp'] as AgentId[]).map((id) => ({ id, available: false, loggedIn: false, loginHint: '', models: [], loading: true }))).map((a) =>
        <div className="agr" key={a.id}><div style={{ minWidth: 0 }}><div className="an">{AGENT_NAME[a.id]}</div>
          <div className="am">{'loading' in a ? `${a.id} 命令行` : !a.available ? '这台电脑上没装' : a.loggedIn ? '已登录' : '装好了，还没登录'}</div>
          {!('loading' in a) && a.available && !a.loggedIn && <div className="cmd"><code>{a.loginHint}</code><button onClick={() => navigator.clipboard.writeText(a.loginHint)}>复制</button></div>}</div>
          <span className={`st ${'loading' in a ? '' : a.loggedIn ? 'ok' : 'no'}`}>{'loading' in a ? <><span className="spin" />检查中</> : a.loggedIn ? '● 能用' : '没登录'}</span></div>)}</div>
      <div className="plan-row">后续制作<AgentPicker agents={agents} choice={choice} onChange={setSelection} /></div>
      <div className="foot"><button className="btn" onClick={() => setStep(4)}>下一步</button><span className="note">没登录的以后在设置里也能接。</span></div>
    </div>}

    {step === 4 && <div className="ob">
      <h1>有哪些素材？</h1>
      <p className="lead">可以先选素材来源或添加文件，也可以直接下一步，稍后再选。</p>
      <div className="sources">{[...new Set([...SOURCES, ...(proj?.settings.sources ?? [])])].map((x) => <div key={x} className={`src ${sources.includes(x) ? 'on' : ''}`} onClick={() => setSources(sources.includes(x) ? sources.filter((y) => y !== x) : [...sources, x])}>
        <div><div className="nm">{x}</div></div><div className="tg" /></div>)}</div>
      <label className="dropzone" style={{ display: 'block', marginTop: 20, cursor: 'pointer' }}>
        {files.length ? `选好了 ${files.length} 个文件` : '选择照片、音视频、PDF 或文档'}<input type="file" multiple accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.txt,.md,.rtf,.ppt,.pptx,.xls,.xlsx,.csv" style={{ display: 'none' }} onChange={(e) => setFiles(Array.from(e.target.files ?? []))} /></label>
      <div className="foot"><button className="btn" onClick={() => setStep(5)}>下一步</button><span className="note">确认项目后保存设置，不会自动扫描文件。</span></div>
    </div>}

    {step === 5 && <div className="ob">
      <h1>连上手机</h1><p className="lead">通过 Tailscale 在外面也能连接 Mac。只用电脑可以跳过。</p>
      <PairingBox />
      <div className="foot"><button className="btn" onClick={() => setStep(6)}>继续</button><button className="btn ghost" onClick={() => setStep(6)}>以后再配</button></div>
    </div>}
    {step === 6 && <div className="ob">
      <h1>从「{name}」开始</h1>
      <p className="lead">{TYPE_LABEL[type]} · {AGENT_NAME[agent]}{proj?.settings.destination && ' · ' + DEST_LABEL[proj.settings.destination]}{proj?.settings.ratio && ' · ' + proj.settings.ratio}</p>
      <div className="quote">{text}</div>
      <p className="lead">写一句想法，选好素材，就能开始制作。</p>
      <div className="foot"><button className="btn" aria-busy={pending === 'create'} disabled={busy} onClick={finish}>{busy ? '正在创建…' : '创建并进入创作空间'}</button></div>
    </div>}
  </section>;
}
