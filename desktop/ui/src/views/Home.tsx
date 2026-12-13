import { Button } from '../components/ui/button';
import { useEffect, useState } from 'react';
import type { Job, Project, Work } from '../../../server/types';
import { coverUrl, videoUrl } from '../api';
import { workStatus } from '../work/workStatus';
import { go, jobFor, useStudio } from '../store';
import { DEST_LABEL, fmt, TYPE_LABEL, when } from '../meta';
import { ProjectArt } from './ProjectArt';
import './home.css';

const active = (job?: Job) => job?.status === 'running' || job?.status === 'queued';
const pending = (w: Work) => !w.currentVersion || w.currentVersion !== w.preparedVersion;

function ProjectCard({ project }: { project: Project }) {
  const s = useStudio();
  const open = (hash: string) => { s.setCurrent(project.id); go(hash); };
  const topics = s.topics.filter(t => t.projectId === project.id && t.status === 'new');
  const works = s.works.filter(w => w.projectId === project.id);
  const materials = s.materials.filter(m => m.projectId === project.id);
  const running = works.filter(w => active(jobFor(s.jobs, w.id)));
  const waiting = works.filter(w => w.projectId !== s.freeplay?.id && pending(w) && !running.includes(w));
  const featured = waiting[0] ?? running[0] ?? works[0];
  const job = featured && jobFor(s.jobs, featured.id);
  const version = featured?.versions.find(v => v.n === featured.currentVersion);
  const duration = version?.edit.segments.reduce((t, x) => t + x.src.end - x.src.start, 0);
  const action = active(job) ? '看进度' : job?.status === 'failed' ? '查看详情' : !version ? '看对话'
    : version.motion && !version.motion.passed ? '去修改' : pending(featured) ? '去审片' : '查看作品';
  const more = [...waiting, ...running, ...works.slice(0, 3).filter(w => !pending(w) && !running.includes(w))]
    .filter(w => w !== featured);
  return <article className={'home-project ' + project.type}>
    <button className="project-jacket" onClick={() => open('#/ws')}>
      <ProjectArt orbit={project.type === 'ad' || project.type === 'media'} />
      <span>{TYPE_LABEL[project.type]}<i />{DEST_LABEL[project.settings.destination]}</span>
      <strong title={project.name}>{project.name}</strong>
      <b>＋ 开始创作</b>
    </button>
    {featured ? <button className="project-feature" onClick={() => open('#/works/' + featured.id)}>
      {version ? <span className="project-preview">
        <video muted playsInline preload="metadata" src={videoUrl(featured.id, version.n) + '#t=0.2'}
          onMouseEnter={e => {
            if (!matchMedia('(prefers-reduced-motion: reduce)').matches) void e.currentTarget.play().catch(() => {});
          }}
          onMouseLeave={e => { e.currentTarget.pause(); e.currentTarget.currentTime = .2; }} />
        {featured.coverUpdatedAt && <img alt="" src={coverUrl(featured)} />}
        <time>{fmt(duration ?? 0)}</time>
      </span> : <span className="project-script">{featured.script.slice(0, 48)}</span>}
      <span className="project-copy">
        <span className={'project-state' + (active(job) ? ' busy' : pending(featured) || job?.status === 'failed' ? ' waiting' : '')}>
          {workStatus(featured, job)}
        </span>
        <strong>{featured.title}</strong>
        <small>{when(version?.createdAt ?? featured.createdAt)} 更新</small>
      </span>
      <span className="project-action">{action} <span>→</span></span>
    </button> : !topics.length && <div className="project-empty">
      <strong>{materials.length ? '从已有素材里找选题' : '从一句想法开始'}</strong>
      <p>{project.settings.goal || '打开创作空间，写下这个项目的第一个故事。'}</p>
    </div>}
    {more.map(w => <button className="project-line" key={w.id} onClick={() => open('#/works/' + w.id)}>
      <span>{w.title}</span><small>{workStatus(w, jobFor(s.jobs, w.id))}</small>
    </button>)}
    {topics.length > 0 && <button className="project-line" onClick={() => open('#/ws')}>
      <span>{topics[0].title}</span><small>{topics.length} 个新选题 →</small>
    </button>}
    <footer>
      <button onClick={() => open('#/lib')}>
        <svg viewBox="0 0 24 24"><path d="M3 7V5a1 1 0 0 1 1-1h6l3 3h7a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18"/></svg>
        素材 {materials.length}
      </button>
      <button onClick={() => open('#/works')}>
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>
        作品 {works.length}
      </button>
    </footer>
  </article>;
}

export function Home({ onCreate }: { onCreate(): void }) {
  const s = useStudio();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(tick);
  }, []);
  const count = s.works.filter(w => w.projectId !== s.freeplay?.id && pending(w) && !active(jobFor(s.jobs, w.id))).length
    + s.topics.filter(t => t.projectId !== s.freeplay?.id && t.status === 'new').length;
  return <section className="view on" id="v-home">
    <div className="project-shelf">
      <header>
        <div>
          <h1>全部项目 <span>{s.projects.length}</span></h1>
          <p>{now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
            {count > 0 && <span>有 {count} 件事等你确认</span>}
          </p>
        </div>
        <Button onClick={onCreate}>＋ 新建项目</Button>
      </header>
      <div className="project-grid">{s.projects.map(p => <ProjectCard project={p} key={p.id} />)}</div>
    </div>
  </section>;
}
