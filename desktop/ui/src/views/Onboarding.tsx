import { useState } from 'react';
import { api } from '../api';
import { AGENT_NAME, TYPE_COLOR, TYPE_LABEL } from '../meta';
import { go, useStudio } from '../store';
import { AgentPicker } from './AgentPicker';
import type { AgentChoice, AgentId, Project, ProjectType } from '../../../server/types';
import { NP_EXAMPLES, planCredit, planFromSentence, useAgents, type Draft } from './projectPlanning';
import { PairingBox } from './Settings';
import { uploadFiles } from './uploadFiles';

const EX_TYPES: ProjectType[] = ['personal-ip', 'hot-news', 'media', 'ad'];
const SOURCES: Record<ProjectType, string[]> = {
  'personal-ip': ['代码仓库', '截图和录屏', '手机相册', '语音备忘'],
  'hot-news': ['官方博客和更新日志', 'X 上关注的账号', 'Hacker News 首页'],
  media: ['选题池', '热点雷达'],
  ad: ['产品图', '参考片'],
};

export function Onboarding({ onCreate }: { onCreate(): void }) {
  const s = useStudio();
  const [step, setStep] = useState(1);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<'agent' | 'manual' | 'create' | null>(null);
  const busy = pending !== null;
  const [err, setErr] = useState('');
  const [proj, setProj] = useState<Draft | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<ProjectType>('personal-ip');
  const [selection, setSelection] = useState<AgentChoice | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const agents = useAgents();
  const choice = selection ?? { agent: agents?.find(a => a.loggedIn)?.id ?? 'claude' };
  const { agent, model } = choice;

  const [files, setFiles] = useState<File[]>([]);
  const [example, setExample] = useState<ProjectType>('personal-ip');
  const recognize = async (manual = false) => {
    setPending(manual ? 'manual' : 'agent'); setErr('');
    try {
      setSelection(choice);
      const p = await planFromSentence(text.trim(), choice, manual ? example : undefined);
      setProj(p); setName(p.name); setType(p.type); setSources(SOURCES[p.type]);
    } catch (e) { setErr((e as Error).message); } finally { setPending(null); }
  };
  const finish = async () => {
    if (!proj || busy) return;
    setPending('create');
    try {
      const defaults = type === proj.type ? {} : { destination: undefined, triggers: undefined };
      const settings = { ...proj.settings, ...defaults, sources, production: choice };
      const p = await api.post<Project>('/api/projects/confirm', { name: name.trim(), type, settings });
      s.setCurrent(p.id); go('#/ws');
      if (type === 'ad' && files.length) await uploadFiles(files, p.id).catch(() => s.toast('请在素材库重新添加文件'));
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
      <div className="foot"><button className="btn" onClick={() => setStep(2)}>一句话开始</button><button className="btn ghost" onClick={onCreate}>从模板开始</button>
        {s.freeplay && <button className="btn ghost" onClick={() => { s.setCurrent(s.freeplay!.id); go('#/ws'); }}>✦ 路人模式</button>}</div>
    </div>}

    {step === 2 && <div className="ob">
      <h1>你想做什么？</h1><p className="lead">一句话就行，说你想让谁看到什么。剩下的我先定一版，你再改。</p>
      <textarea id="obT" value={text} disabled={busy} onChange={(e) => { setText(e.target.value); setProj(null); setErr(''); }} placeholder="比如：我在做一个 App，想把开发过程讲给同行听" />
      <div className="obex">{NP_EXAMPLES.map((e, i) => <button key={e} disabled={busy} onClick={() => { setText(e); setExample(EX_TYPES[i]); setProj(null); setErr(''); }}>
        <div className="picon" style={{ background: TYPE_COLOR[EX_TYPES[i]] }}>{TYPE_LABEL[EX_TYPES[i]][0]}</div><div><div className="tl">{TYPE_LABEL[EX_TYPES[i]]}</div><div className="tx">{e}</div></div></button>)}</div>
      {!proj && <div className="plan-row">生成方案<AgentPicker agents={agents} choice={choice} disabled={busy}
        onChange={next => { setSelection(next); setErr(''); }} /></div>}
      {proj && <div className="recog"><div className="rl">{planCredit(proj)}</div><div className="rr">
        <label>项目名</label><input value={name} onChange={(e) => setName(e.target.value)} />
        <label>类型</label><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><select value={type} onChange={(e) => { setType(e.target.value as ProjectType); setSources(SOURCES[e.target.value as ProjectType]); }}>
          {EX_TYPES.map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}</select><span className="muted" style={{ fontSize: 12 }}>决定创作空间长什么样</span></div>
      </div></div>}
      <div className="foot">
        {proj ? <button className="btn" disabled={!name.trim()} onClick={() => setStep(3)}>下一步</button>
          : <button className="btn" aria-busy={pending === 'agent'} disabled={!text.trim() || busy} onClick={() => recognize()}>
            {pending === 'agent' ? '正在整理方案…' : `让 ${AGENT_NAME[agent]} 生成方案`}
          </button>}
        {proj && <button className="btn ghost" onClick={() => setProj(null)}>重新选择</button>}
        {!proj && <button className="btn ghost" aria-busy={pending === 'manual'} disabled={!text.trim() || busy} onClick={() => recognize(true)}>自己设置</button>}</div>
      {err && <p role="alert" className="lead">没能整理出方案，可以先自己设置。{err.slice(0, 110)}</p>}
    </div>}

    {step === 3 && <div className="ob">
      <h1>后续制作交给谁？</h1><p className="lead">选题、口播稿和剪辑默认用这里的设置。换助手或模型不会改动刚才的方案。</p>
      <div className="agl">{(agents ?? (['claude', 'codex', 'bp'] as AgentId[]).map((id) => ({ id, available: false, loggedIn: false, loginHint: '', models: [], loading: true }))).map((a) =>
        <div className="agr" key={a.id}><div style={{ minWidth: 0 }}><div className="an">{AGENT_NAME[a.id]}</div>
          <div className="am">{'loading' in a ? `${a.id} 命令行` : !a.available ? '这台电脑上没装' : a.loggedIn ? '已登录' : '装好了，还没登录'}</div>
          {!('loading' in a) && a.available && !a.loggedIn && <div className="cmd"><code>{a.loginHint}</code><button onClick={() => navigator.clipboard.writeText(a.loginHint)}>复制</button></div>}</div>
          <span className={`st ${'loading' in a ? '' : a.loggedIn ? 'ok' : 'no'}`}>{'loading' in a ? <><span className="spin" />检查中</> : a.loggedIn ? '● 能用' : '没登录'}</span></div>)}</div>
      <div className="plan-row">后续制作<AgentPicker agents={agents} choice={choice} onChange={setSelection} /></div>
      <div className="foot"><button className="btn" onClick={() => setStep(4)}>下一步</button><span className="note">没登录的以后在设置里也能接。</span></div>
    </div>}

    {step === 4 && <div className="ob">
      <h1>{type === 'ad' ? '给我点东西看' : '素材从哪来'}</h1>
      <p className="lead">{type === 'ad' ? '先选几张产品图或喜欢的参考片，也可以留到创作空间再加。' : type === 'personal-ip' ? '你平时做的事就是素材。也可以随时在手机上收，或者把文件拖进素材库。' : '选出这个项目想关注的来源。'}</p>
      {type === 'ad' ? <label className="dropzone" style={{ display: 'block', marginTop: 20, cursor: 'pointer' }}>
        {files.length ? `选好了 ${files.length} 个文件` : '点这里选产品图和参考片'}<input type="file" multiple style={{ display: 'none' }} onChange={(e) => setFiles(Array.from(e.target.files ?? []))} /></label>
        : <div className="sources">{SOURCES[type].map((x) => <div key={x} className={`src ${sources.includes(x) ? 'on' : ''}`} onClick={() => setSources(sources.includes(x) ? sources.filter((y) => y !== x) : [...sources, x])}>
          <div><div className="nm">{x}</div></div><div className="tg" /></div>)}</div>}
      <div className="foot"><button className="btn" onClick={() => setStep(5)}>下一步</button><span className="note">确认项目后保存设置，不会自动扫描文件。</span></div>
    </div>}

    {step === 5 && <div className="ob">
      <h1>连上手机</h1><p className="lead">通过 Tailscale 在外面也能连接 Mac。只用电脑可以跳过。</p>
      <PairingBox />
      <div className="foot"><button className="btn" onClick={() => setStep(6)}>继续</button><button className="btn ghost" onClick={() => setStep(6)}>以后再配</button></div>
    </div>}
    {step === 6 && <div className="ob">
      <h1>从「{name}」开始</h1>
      <p className="lead">{TYPE_LABEL[type]} · {AGENT_NAME[agent]}{model && ' / ' + model}</p>
      <div className="quote">{text}</div>
      <p className="lead">{type === 'personal-ip' ? '写一句想法，或从 Git 提交记录开始。确认脚本后就能制作视频。' : '进创作空间添加素材，随时可以调整项目设置。'}</p>
      <div className="foot"><button className="btn" aria-busy={pending === 'create'} disabled={busy} onClick={finish}>{busy ? '正在创建…' : '创建并进入创作空间'}</button></div>
    </div>}
  </section>;
}
