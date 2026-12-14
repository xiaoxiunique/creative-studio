import { ArrowUp, Shuffle, SlidersHorizontal } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { useRef, useState } from 'react';
import { api, newClientId, waitJob } from '../api';
import { AgentPicker, AgentGuide } from './AgentPicker';
import { useAgents } from './projectPlanning';
import { DEST_LABEL, AGENT_NAME, when } from '../meta';
import { go, useStudio } from '../store';
import type { ConversationSummary, Inspiration, Job } from '../../../server/types';
import { ProjectSettingsSheet } from './NewProject';
import { templates } from './projectTemplates';
import { MaterialPreview, StageBadge } from './Materials';
import { uploadFiles } from './uploadFiles';
import { MaterialPicker } from '../work/MaterialPicker';
import { FilmGrid } from './WorksList';
import './workspace.css';

function Spark({ deck, onPick, disabled }: { deck: Inspiration; onPick(idea: string): void; disabled: boolean }) {
  const draw = (items: string[], last?: string) => {
    const choices = items.filter(item => item !== last);
    return choices[Math.floor(Math.random() * choices.length)];
  };
  const [subject, setSubject] = useState(() => draw(deck.subjects));
  const [angle, setAngle] = useState(() => draw(deck.angles));
  return <div className="spark">
    <div className="spark-label">✦　随机灵感</div>
    <div key={subject} aria-live="polite"><h2>{subject}</h2><p>{angle}</p></div>
    <div className="spark-actions">
      <Button size="sm" disabled={disabled} onClick={() => onPick(subject + '。' + angle)}>用这个想法</Button>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => {
        setSubject(draw(deck.subjects, subject)); setAngle(draw(deck.angles, angle));
      }}><Shuffle data-icon="inline-start" />换一个</Button>
    </div>
    <div className="spark-art" aria-hidden="true"><i /><i /><i>✦</i></div>
  </div>;
}

export function Workspace() {
  const s = useStudio();
  const p = s.current!;
  const deck = p.inspiration;
  const agents = useAgents();
  const ready = agents?.filter(a => a.available && a.loggedIn);
  const auto = ready?.find(a => a.id === p.settings.production.agent) ?? ready?.[0];
  const choice = auto && auto.id !== p.settings.production.agent ? { agent: auto.id } : p.settings.production;
  const setAgent = async (next: typeof choice) => {
    await api.patch('/api/freeplay/agent', next);
    await s.refresh();
  };
  const template = templates.find(t => t.id === p.settings.templateId);
  const key = 'brief:' + p.id;
  const [brief, setBrief] = useState(() => sessionStorage.getItem(key) || '');
  const [materialIds, setMaterialIds] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const topics = s.topics.filter(t => t.projectId === p.id && t.status === 'new');
  const works = s.works.filter(w => w.projectId === p.id);
  const mats = s.materials.filter(m => m.projectId === p.id);
  const active = Object.values(s.jobs).find(j => j.projectId === p.id && j.kind === 'topics' && ['running', 'queued'].includes(j.status));
  const pending = busy || (active && '正在找选题');
  const write = (value: string) => { setBrief(value); sessionStorage.setItem(key, value); };
  const append = (text: string) => {
    write([brief.trim(), text].filter(Boolean).join('\n'));
    input.current?.focus();
  };
  const applyAgent = async () => {
    if (!deck) return;
    if (!auto) throw Error('请先安装并登录一个助手');
    await setAgent(choice);
  };
  const run = async (label: string, url: string) => {
    if (pending) return;
    setBusy(label); setError('');
    try {
      await applyAgent();
      const job = await api.post<Job>(url, {});
      const resultWorkId = job.workId ?? (await waitJob(job.id)).resultWorkId;
      await s.refresh();
      if (resultWorkId && input.current) go('#/works/' + resultWorkId);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const addFiles = async (files: FileList) => {
    if (pending || !files.length) return;
    setBusy('正在收集素材'); setError('');
    try { const added = await uploadFiles(files, p.id); setMaterialIds(ids => [...ids, ...added.map(m => m.id)]); await s.refresh(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  // 想法先进对话：助手讨论、给出制作提议，作者确认才开工。
  const start = async () => {
    if (pending || !brief.trim()) return;
    setBusy('正在提交'); setError('');
    try {
      await applyAgent();
      const chat = await api.post<ConversationSummary>('/api/projects/' + p.id + '/conversations');
      await api.post('/api/projects/' + p.id + '/chat', { conversationId: chat.id, text: brief.trim(), materialIds,
        batchId: newClientId(), tzOffset: -new Date().getTimezoneOffset() });
      sessionStorage.removeItem(key);
      go('#/chat/' + chat.id);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const discover = () => run('正在找选题', '/api/projects/' + p.id + '/topics');
  return <section className="view on"><div className="page"><div className="studio-page">
    {deck ? <>
      <div className="compose-title"><h1>随便做点什么？</h1>
        <p>不用建项目。随手抽个灵感，或直接写下你的想法。作品只留在路人模式里。</p></div>
      <Spark deck={deck} disabled={!!pending} onPick={append} />
    </> : <><header><span>{p.name}　/　{DEST_LABEL[p.settings.destination]}</span>
      <Button variant="ghost" onClick={() => setEditing(true)} title={AGENT_NAME[p.settings.production.agent]}>项目设置</Button></header>
    <div className="compose-title"><h1>今天想分享什么？</h1>
      <p>选择素材，说说你想怎么做。成片后可以继续聊着改。</p></div></>}
    <div className="composer" onDragOver={e => e.preventDefault()}
      onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}>
      <Textarea id="brief" ref={input} aria-label="视频想法" autoFocus={s.route.view === 'ws'} disabled={!!pending}
        value={brief} placeholder="描述你想要的视频。比例、配音、配乐也可以一起说…"
        onChange={e => write(e.target.value)} onKeyDown={e => {
          if (e.metaKey && e.key === 'Enter' && brief.trim()) start();
        }} />
      <MaterialPicker projectId={p.id} ids={materialIds} change={setMaterialIds} />
      <footer>
        {deck ? <AgentPicker agents={agents} choice={choice} disabled={!!pending} onChange={next => setAgent(next).catch(e => setError(e.message))} /> : <Button variant="secondary" title="在项目设置中更换制作助手" onClick={() => setEditing(true)}><SlidersHorizontal data-icon="inline-start" />制作选项</Button>}
        <Button title="⌘ Enter" aria-busy={!!pending} disabled={!!pending || (deck && !auto) || !brief.trim()} onClick={start}>{pending || <>开始创作<ArrowUp data-icon="inline-end" /></>}</Button>
      </footer>
    </div>
    {!deck && <AgentGuide agents={agents} />}
    {error && <p role="alert" className="render-status failed">{error}</p>}
    <div className="quick-start">
      {template && <button disabled={!!pending} onClick={() => append(template.starter)}>
        <i>✎</i><b>按示例填写</b><small>{template.label} · {template.duration}</small></button>}
      <label><i>＋</i><b>导入本地素材</b><small>照片、音视频、PDF 或文档</small>
        <input type="file" disabled={!!pending} multiple accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.txt,.md,.rtf,.ppt,.pptx,.xls,.xlsx,.csv" onChange={async e => {
          const el = e.currentTarget; if (el.files) await addFiles(el.files); el.value = '';
        }} /></label>
      <button disabled={!!pending} onClick={mats.length ? discover : () => go('#/lib')}>
        <i>✦</i><b>{mats.length ? '从素材里找选题' : '打开素材库'}</b><small>{mats.length ? '从 ' + mats.length + ' 条素材里找创作方向' : '查看手机传来的内容，或记下想法'}</small></button>
    </div>
    {works.length > 0 && <><header><h2>继续创作</h2><button onClick={() => go('#/works')}>全部作品 ›</button></header>
      <FilmGrid works={works.slice(0, 3)} /></>}
    {topics.length > 0 && <><header><h2>值得分享的故事</h2></header>
      <div className="stack">{topics.map(t => <div className="topic" key={t.id}>
        <div><b>{t.title}</b><p>{t.why}</p><p>{t.materialIds.length} 条素材 · {when(t.createdAt)}</p></div>
        <div className="acts"><Button size="sm" disabled={!!pending} onClick={() => run('正在提交', '/api/topics/' + t.id + '/work')}>就做这条</Button></div>
      </div>)}</div></>}
    {mats.length > 0 && <><header><h2>最近素材</h2><button onClick={() => go('#/lib')}>全部素材 ›</button></header>
      <div className="recent-media">{mats.slice(0, 5).map(m => <button key={m.id} onClick={() => go('#/lib?focus=' + m.id)}>
        <MaterialPreview m={m} /><StageBadge m={m} /></button>)}</div></>}
    {!deck && !mats.length && !topics.length && !works.length && <div className="first-film">
      <div className="frame-art" aria-hidden="true"><i /><i /><i /></div>
      <div><b>{template ? '选题示例：' + template.example : '从一个想法或几份素材开始'}</b>
        <p>{template ? template.structure.join(' → ') : '可以先加素材，也可以只发一句想法。'}</p>
        <button onClick={() => input.current?.focus()}>写下想法　→</button></div>
    </div>}
  </div></div>
    {editing && <ProjectSettingsSheet project={p} onClose={() => setEditing(false)} />}
  </section>;
}
