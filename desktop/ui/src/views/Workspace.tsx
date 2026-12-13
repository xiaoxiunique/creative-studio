import { useRef, useState } from 'react';
import { api, waitJob } from '../api';
import { DEST_LABEL, maker, when } from '../meta';
import { go, useStudio } from '../store';
import type { Inspiration, Job } from '../../../server/types';
import { ProjectSettingsSheet } from './NewProject';
import { templates } from './projectTemplates';
import { MaterialPreview } from './Materials';
import { uploadFiles } from './uploadFiles';
import { WaitingChat } from '../work/CreationChat';
import { ReferenceImages } from '../work/VideoForm';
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
      <button className="btn sm" disabled={disabled} onClick={() => onPick(subject + '。' + angle)}>用这个想法</button>
      <button disabled={disabled} onClick={() => {
        setSubject(draw(deck.subjects, subject)); setAngle(draw(deck.angles, angle));
      }}>⤨　换一个</button>
    </div>
    <div className="spark-art" aria-hidden="true"><i /><i /><i>✦</i></div>
  </div>;
}

export function Workspace() {
  const s = useStudio();
  const p = s.current!;
  const deck = p.inspiration;
  const template = templates.find(t => t.id === p.settings.templateId);
  const key = 'brief:' + p.id;
  const [brief, setBrief] = useState(() => sessionStorage.getItem(key) || '');
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [writing, setWriting] = useState(false);
  const [followup, setFollowup] = useState('');
  const followupText = useRef('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const waiting = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const topics = s.topics.filter(t => t.projectId === p.id && t.status === 'new');
  const works = s.works.filter(w => w.projectId === p.id);
  const mats = s.materials.filter(m => m.projectId === p.id);
  const photos = mats.filter(m => m.file && (m.kind === 'photo' || m.kind === 'screenshot'));
  const active = Object.values(s.jobs).find(j => j.projectId === p.id && ['running', 'queued'].includes(j.status));
  const pending = busy || (active && (active.kind === 'script' ? '正在写脚本' : '正在找选题'));
  const write = (value: string) => { setBrief(value); sessionStorage.setItem(key, value); };
  const append = (text: string) => {
    write([brief.trim(), text].filter(Boolean).join('\n'));
    input.current?.focus();
  };
  const run = async (label: string, url: string, direct = false) => {
    if (pending) return;
    setBusy(label); setError(''); setWriting(direct);
    try {
      const job = await api.post<Job>(url, direct ? { brief, chat: true, images } : {});
      const { resultWorkId } = await waitJob(job.id);
      await s.refresh();
      if (direct) sessionStorage.removeItem(key);
      if (resultWorkId && (input.current || waiting.current)) {
        if (direct && followupText.current) sessionStorage.setItem('creation-draft:' + resultWorkId, followupText.current);
        else if (direct) sessionStorage.setItem('auto-film', resultWorkId);
        go('#/works/' + resultWorkId);
      }
    } catch (e) { setError((e as Error).message); setWriting(false); } finally { setBusy(''); }
  };
  const addFiles = async (files: FileList) => {
    if (pending || !files.length) return;
    setBusy('正在收集素材'); setError('');
    try { await uploadFiles(files, p.id); await s.refresh(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const readChanges = async () => {
    const log = await window.shizhen?.recentChanges();
    if (log === '') setError('没有读到提交记录，请选择有提交的 Git 项目。');
    else if (log) append('从下面的改动里挑一件值得讲的事，介绍我解决的问题：\n' + log);
  };
  const start = () => run('正在写脚本', '/api/projects/' + p.id + '/brief', true);
  const discover = () => run('正在找选题', '/api/projects/' + p.id + '/topics');
  if (writing) return <div ref={waiting}><WaitingChat brief={brief} images={images} draft={followup}
    write={value => { followupText.current = value; setFollowup(value); }} /></div>;
  return <section className="view on"><div className="page"><div className="studio-page">
    {deck ? <>
      <div className="compose-title"><h1>随便做点什么？</h1>
        <p>不用建项目。随手抽个灵感，或直接写下你的想法。作品只留在路人模式里。</p></div>
      <Spark deck={deck} disabled={!!pending} onPick={append} />
    </> : <><header><span>{p.name}　/　{DEST_LABEL[p.settings.destination]}</span>
      <button onClick={() => setEditing(true)} title={maker(p.settings.production)}>项目设置</button></header>
    <div className="compose-title"><h1>今天想分享什么？</h1>
      <p>发出想法后，可以继续聊脚本、画面和声音。</p></div></>}
    <div className="composer" onDragOver={e => e.preventDefault()}
      onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}>
      <textarea id="brief" ref={input} aria-label="视频想法" autoFocus={s.route.view === 'ws'} disabled={!!pending}
        value={brief} placeholder={deck ? '也可以从一个词、一句对白开始…' : template ? template.starter : p.type === 'personal-ip' ? '比如，讲讲我为什么把手机连接电脑的步骤从三步减到了一步…' : p.settings.goal || '这条视频想讲什么？'}
        onChange={e => write(e.target.value)} onKeyDown={e => {
          if (e.metaKey && e.key === 'Enter' && brief.trim() && brief.length <= 2000) start();
        }} />
      {photos.length > 0 && <details className="brief-images">
        <summary>参考图{images.length ? ' · 已选 ' + images.length + ' 张' : ' · 可选'}</summary>
        <ReferenceImages photos={photos} images={images} change={setImages} />
      </details>}
      <footer>
        {deck ? <span className="maker-link">{maker(p.settings.production)}</span> : <button className="maker-link" title="在项目设置中更换制作助手" onClick={() => setEditing(true)}>{maker(p.settings.production)} ﹀</button>}
        {brief.length > 1800 && <span>{brief.length}/2000</span>}
        <button className="btn" title="⌘ Enter" aria-busy={!!pending} disabled={!!pending || !brief.trim() || brief.length > 2000} onClick={start}>{pending || '开始创作　↑'}</button>
      </footer>
    </div>
    {error && <p role="alert" className="render-status failed">{error}</p>}
    <div className="quick-start">
      {template && template.type !== 'personal-ip' ? <button disabled={!!pending} onClick={() => append(template.starter)}>
        <i>✎</i><b>按示例填写</b><small>{template.label} · {template.duration}</small></button> : window.shizhen?.recentChanges && <button disabled={!!pending} onClick={readChanges}>
        <i>&lt;/&gt;</i><b>从开发记录开始</b><small>选 Git 项目，预览最近的提交标题</small></button>}
      <label><i>＋</i><b>导入本地素材</b><small>选择截图、照片或视频，存入素材库</small>
        <input type="file" disabled={!!pending} multiple accept="image/*,video/*,audio/*" onChange={async e => {
          const el = e.currentTarget; if (el.files) await addFiles(el.files); el.value = '';
        }} /></label>
      <button disabled={!!pending} onClick={mats.length ? discover : () => go('#/lib')}>
        <i>✦</i><b>{mats.length ? '从素材里找选题' : '打开素材库'}</b><small>{mats.length ? '从 ' + mats.length + ' 条素材里提炼故事' : '查看手机传来的内容，或记下想法'}</small></button>
    </div>
    {works.length > 0 && <><header><h2>继续创作</h2><button onClick={() => go('#/works')}>全部作品 ›</button></header>
      <FilmGrid works={works.slice(0, 3)} /></>}
    {topics.length > 0 && <><header><h2>值得分享的故事</h2></header>
      <div className="stack">{topics.map(t => <div className="topic" key={t.id}>
        <div><b>{t.title}</b><p>{t.why}</p><p>{t.materialIds.length} 条素材 · {when(t.createdAt)}</p></div>
        <div className="acts"><button className="btn sm" disabled={!!pending} onClick={() => run('正在写脚本', '/api/topics/' + t.id + '/work')}>就做这条</button></div>
      </div>)}</div></>}
    {mats.length > 0 && <><header><h2>最近素材</h2><button onClick={() => go('#/lib')}>全部素材 ›</button></header>
      <div className="recent-media">{mats.slice(0, 5).map(m => <button key={m.id} onClick={() => go('#/lib?focus=' + m.id)}>
        <MaterialPreview m={m} /></button>)}</div></>}
    {!deck && !mats.length && !topics.length && !works.length && <div className="first-film">
      <div className="frame-art" aria-hidden="true"><i /><i /><i /></div>
      <div><b>{template ? '选题示例：' + template.example : '不用出镜，也能做第一条视频'}</b>
        <p>{template ? template.structure.join(' → ') : '确认脚本后，助手会设计分镜、制作画面并配音。'}</p>
        <button onClick={() => input.current?.focus()}>写下想法　→</button></div>
    </div>}
  </div></div>
    {editing && <ProjectSettingsSheet project={p} onClose={() => setEditing(false)} />}
  </section>;
}
