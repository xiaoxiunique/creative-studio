import { SquarePen } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '../../../server/types';
import { api } from '../api';
import { Button } from '../components/ui/button';
import { VideoActivity } from './VideoActivity';
import { go, jobFor, useStudio } from '../store';
import { clearConversationCache } from '../useConversationData';
import { conversationActionStatus, conversationListTitle, workCoverSrc } from '../views/chat/timeline';
import { WorkThumb } from '../views/chat/WorkCard';
import { ProjectSwitcher } from './ProjectSwitcher';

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
        clearConversationCache();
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
      {list.map(conversation => {
        const work = conversation.workId ? byId.get(conversation.workId) : undefined;
        const job = work && jobFor(jobs, work.id);
        const version = work?.versions.find(item => item.n === work.currentVersion);
        const active = job?.status === 'running' || job?.status === 'queued';
        const status = conversationActionStatus(work, job);
        const failed = status?.tone === 'failed';
        const label = conversationListTitle(conversation.title, work);
        return <button key={conversation.id} title={label}
          aria-current={route.view === 'chat' && route.id === conversation.id ? 'page' : undefined}
          onClick={() => go('#/chat/' + conversation.id)}>
          <span className="recent-title">
            <span>{label}</span>
            {status && <small className={status.tone === 'waiting' ? 'is-waiting' : failed ? 'is-failed' : undefined}>
              {(status.tone === 'waiting' || status.tone === 'active') && <i className={`wait-dot${status.tone === 'active' ? ' is-active' : ''}`} aria-hidden="true" />}
              {status.text}
            </small>}
          </span>
          {work && <WorkThumb
            src={workCoverSrc(work, version, job)}
            size="sidebar"
            active={active}
            failed={failed && !version}
          />}
        </button>;
      })}
    </div>
  </>;
}
