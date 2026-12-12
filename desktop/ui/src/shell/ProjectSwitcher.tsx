import { useEffect, useState } from 'react';
import { DEST_LABEL, TYPE_BADGE, TYPE_LABEL } from '../meta';
import { go, useStudio } from '../store';
import type { Project, ProjectType } from '../../../server/types';
import { ProjectAvatar } from './ProjectAvatar';

const sub = (p: Project) => `${TYPE_LABEL[p.type]} · ${DEST_LABEL[p.settings.destination] ?? p.settings.destination}`;
const detail = (p: Project) => p.settings.goal || DEST_LABEL[p.settings.destination] || '';

export function ProjectSwitcher({ onCreate }: { onCreate(): void }) {
  const s = useStudio();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [open]);
  const p = s.current!;
  const groups = (Object.keys(TYPE_LABEL) as ProjectType[]).map((t) => [t, s.projects.filter((x) => x.type === t)] as const).filter(([, l]) => l.length);
  const pick = (id: string) => { s.setCurrent(id); setOpen(false); go('#/ws'); };
  return <>
    <button className="psw" title="切换项目" onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>
      {p.inspiration ? <span className="roam-icon">✦</span> : <ProjectAvatar p={p} />}
      <div style={{ minWidth: 0 }}><div className="pn">{p.name}<span className="sw">⇆</span></div><div className="ps">{p.inspiration ? '随手试试' : sub(p)}</div></div>
    </button>
    {open && <div className="pmenu on" style={{ top: 60 }} onClick={(e) => e.stopPropagation()}>
      <div className="ph"><b>切换项目</b><button title="新建项目" onClick={() => { setOpen(false); onCreate(); }}>＋</button></div>
      {groups.map(([t, list]) => <div key={t}>
        <div className="pg"><span className="pbadge" style={{ position: 'static', boxShadow: '0 0 0 1px var(--line)' }}>{TYPE_BADGE[t]}</span>{TYPE_LABEL[t]}</div>
        {list.map((x) => <button key={x.id} className={`pi ${x.id === p.id ? 'on' : ''}`} onClick={() => pick(x.id)}>
          <ProjectAvatar p={x} badge={false} />
          <div style={{ minWidth: 0 }}><div className="pn">{x.name}</div><div className="ps">{detail(x)}</div></div>
          {x.id === p.id && <span className="ck">✓</span>}
        </button>)}
      </div>)}
      <button className="new" onClick={() => { setOpen(false); onCreate(); }}>＋ 新建项目</button>
    </div>}
  </>;
}
