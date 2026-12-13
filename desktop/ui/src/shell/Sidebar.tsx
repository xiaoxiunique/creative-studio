import { Button } from '../components/ui/button';
import { VideoActivity } from './VideoActivity';
import { go, useStudio } from '../store';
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
  const pid = s.currentId;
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
      s.setCurrent(loose ? '' : s.freeplay!.id); go('#/ws');
    }}><span className="ni">{loose ? '←' : '✦'}</span>{loose ? (s.projects.length ? '返回项目' : '退出路人模式') : '路人模式'}</button></div>}
    {!loose && s.projects.length > 1 && <div className="nav"><Item v={v} view="home" icon="⌂" label="全部项目" ct={waits} hash="#/home" /></div>}
    <h5>{loose ? '不归入项目' : '当前项目'}</h5>
    <div className="nav subnav">
      <Item v={v} view="ws" icon="◫" label="创作空间" hash="#/ws" />
      <Item v={v} view="lib" icon="▦" label="素材库" ct={mats} hash="#/lib" />
      <Item v={v} view="works" icon="▶" label="作品库" ct={works.length} hash="#/works" />
    </div>
    {works.length > 0 && <h5>最近创作</h5>}
    <div className="films">
      {works.slice(0, 12).map(w => {
        const version = w.versions.find(item => item.n === w.currentVersion);
        const path = '#/works/' + w.id;
        return <div key={w.id} className={s.route.id === w.id ? 'on' : ''}>
          {version?.video && <button className="recent-cover" title="编辑封面" aria-label={'编辑封面：' + w.title} onClick={() => go(path + '?cover')}>
            <CoverThumb work={w} version={version} />
          </button>}
          <button className="recent-title" title={w.title} onClick={() => go(path)}>
            <span>{w.title}</span>
            <small>{version ? 'v' + version.n + (w.coverUpdatedAt ? ' · 已设封面' : ' · 封面待选') : '创作中'}</small>
          </button>
        </div>;
      })}
    </div>
    <div className="bottom">
      <VideoActivity />
      <div className="nav"><Item v={v} view="accounts" icon="◎" label="账号" hash="#/accounts" />
        <Item v={v} view="settings" icon="⚙" label="设置" hash="#/settings" /></div>
      <div className="stat2"><i></i>在这台 Mac 上运行</div>
    </div>
  </aside>;
}
