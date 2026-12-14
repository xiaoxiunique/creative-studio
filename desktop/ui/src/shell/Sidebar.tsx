import { SquarePen } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '../../../server/types';
import { api } from '../api';
import { Button } from '../components/ui/button';
import { VideoActivity } from './VideoActivity';
import { go, jobFor, useStudio } from '../store';
import { workStatus } from '../work/workStatus';
import { ProjectSwitcher } from './ProjectSwitcher';
import { CoverThumb } from '../work/CoverThumb';

const Item = ({ v, view, icon, label, ct, hash }: { v: string; view: string; icon: string; label: string; ct?: number | string; hash: string }) =>
    <button className={v === view || (view === 'works' && v === 'work') ? 'on' : ''} onClick={() => go(hash)}>
      <span className="ni">{icon}</span>{label}{ct !== undefined && <span className={`ct ${view === 'home' && ct ? 'dot' : ''}`}>{ct || ''}</span>}
    </button>;

export function Sidebar({ onCreate }: { onCreate(): void }) {
  const s = useStudio();
  const loose = !!s.current?.inspiration;
  const v = s.route.view === 'home' && (loose || s.projects.length === 1) ? 'ws' : s.route.view;
  const pid = s.current!.id;
  const mats = s.materials.filter((m) => m.projectId === pid).length;
  const works = s.works.filter((w) => w.projectId === pid);
  const waits = s.topics.filter((t) => t.projectId !== s.freeplay?.id && t.status === 'new').length;
  return <aside className="side">
    <ProjectSwitcher onCreate={onCreate} />
    <Button className="start-film" onClick={() => {
      if (v !== 'ws') go('#/ws');
      else document.getElementById('brief')?.focus();
    }}>＋　开始创作</Button>
    {s.freeplay && <div className="nav"><button className="roam-link" onClick={() => {
      s.switchProject(loose ? '' : s.freeplay!.id);
    }}><span className="ni">{loose ? '←' : '✦'}</span>{loose ? (s.projects.length ? '返回项目' : '退出路人模式') : '路人模式'}</button></div>}
    {!loose && s.projects.length > 1 && <div className="nav"><Item v={v} view="home" icon="⌂" label="全部项目" ct={waits} hash="#/home" /></div>}
    <h5>{loose ? '不归入项目' : '当前项目'}</h5>
    <div className="nav subnav">
      <Item v={v} view="ws" icon="◫" label="创作空间" hash="#/ws" />
      <Item v={v} view="lib" icon="▦" label="素材库" ct={mats} hash="#/lib" />
      <Item v={v} view="works" icon="▶" label="作品库" ct={works.length} hash="#/works" />
    </div>
    <Conversations key={pid} projectId={pid} />
    <div className="bottom">
      <VideoActivity />
      <div className="nav"><Item v={v} view="accounts" icon="◎" label="账号" hash="#/accounts" />
        <Item v={v} view="settings" icon="⚙" label="设置" hash="#/settings" /></div>
      <div className="stat2"><i></i>在这台 Mac 上运行</div>
      {window.shizhen?.debug && <button className="debug-reset" onClick={async () => {
        if (!window.confirm('清空所有项目、素材、作品和对话？已登录的平台账号保留，旧数据会备份到 backups 目录。')) return;
        await api.post('/api/debug/reset');
        location.hash = '#/home';
        location.reload();
      }}>清空所有数据<span>调试</span></button>}
    </div>
  </aside>;
}

function Conversations({ projectId }: { projectId: string }) {
  const { route, conversations, works, jobs } = useStudio();
  const [error, fail] = useState('');
  const [creating, wait] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const list = conversations.data ?? [];
  const activeIndex = list.findIndex(c => c.id === route.id);
  useLayoutEffect(() => {
    if (route.view === 'chat' && activeIndex < 0) rows.current?.scrollTo(0, 0);
    else rows.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [route.id, route.view, activeIndex]);
  const create = async () => {
    wait(true); fail('');
    try {
      const chat = await api.post<ConversationSummary>('/api/projects/' + projectId + '/conversations');
      if (!button.current) return;
      if (route.view === 'chat' && route.id === chat.id) document.getElementById('chat-input')?.focus();
      else go('#/chat/' + chat.id);
    } catch (e) { fail((e as Error).message); }
    finally { wait(false); }
  };
  const byId = new Map(works.map(w => [w.id, w]));
  const films = list.flatMap(c => {
    const work = c.workId && byId.get(c.workId);
    return work && work.projectId === projectId ? [work] : [];
  });
  const ideas = list.filter(c => !c.workId);
  return <>
    <div className="nav new-chat">
      <button ref={button} onClick={create} disabled={creating}
        className={route.view === 'chat' && conversations.data && activeIndex < 0 ? 'on' : ''}>
        <SquarePen size={16} />新对话
      </button>
    </div>
    <div className="films" ref={rows}>
      {(error || conversations.error) && <p role="alert">{error || conversations.error?.message}
        <Button variant="link" size="xs" onClick={error ? create : conversations.retry}>重试</Button></p>}
      {!conversations.data && !conversations.error && <p role="status">加载中…</p>}
      {films.length > 0 && <h5>作品</h5>}
      {films.map(w => {
        const version = w.versions.find(item => item.n === w.currentVersion);
        const job = jobFor(jobs, w.id);
        return <button key={w.id} title={w.title} aria-current={route.id === w.id ? 'page' : undefined}
          onClick={() => go('#/works/' + w.id)}>
          {version?.video && <span className="recent-cover"><CoverThumb work={w} version={version} /></span>}
          <span className="recent-title">
            <span>{w.title}</span>
            <small>{job && job.status !== 'done' ? workStatus(w, job)
              : version ? 'v' + version.n + (w.coverUpdatedAt ? ' · 已设封面' : ' · 封面待选') : '创作中'}</small>
          </span>
        </button>;
      })}
      {ideas.length > 0 && <h5>其他对话</h5>}
      {ideas.map(c => <button key={c.id} title={c.title} aria-current={route.id === c.id ? 'page' : undefined}
        onClick={() => go('#/chat/' + c.id)}>
        <span className="recent-title"><span>{c.title}</span></span>
      </button>)}
    </div>
  </>;
}
