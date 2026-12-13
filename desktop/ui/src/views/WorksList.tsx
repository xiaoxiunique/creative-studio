import { Badge } from '../components/ui/badge';
import { LibraryEmpty } from '../components/LibraryEmpty';
import { Clapperboard } from 'lucide-react';
import { Button } from '../components/ui/button';
import type { Work } from '../../../server/types';
import { CoverThumb } from '../work/CoverThumb';
import { go, jobFor, useStudio } from '../store';
import { workStatus } from '../work/workStatus';
import { fmt, when } from '../meta';

export function FilmGrid({ works }: { works: Work[] }) {
  const s = useStudio();
  return <div className="film-grid">{works.map(w => {
    const job = jobFor(s.jobs, w.id);
    const v = w.versions.find(v => v.n === w.currentVersion);
    return <button key={w.id} onClick={() => go('#/works/' + w.id)}>
      <div className="film-cover">
        {!v && <Badge variant={job?.status === 'failed' ? 'destructive' : 'secondary'}>
          {job?.status === 'failed' ? '制作中断' : job?.status === 'running' ? '制作中' : job?.status === 'queued' ? '排队中' : '待制作'}
        </Badge>}
        {v ? <>
        <CoverThumb work={w} version={v} />
        <time>{fmt(v.edit.segments.reduce((t, x) => t + x.src.end - x.src.start, 0))}</time>
      </> : <p>{w.script.slice(0, 75)}</p>}</div>
      <b>{w.title}</b>
      <small>{workStatus(w, job)} · {when(w.createdAt)}</small>
    </button>;
  })}</div>;
}

export function WorksList() {
  const s = useStudio();
  const works = s.works.filter(w => w.projectId === s.currentId);
  return <section className="view on"><div className="page"><div className="studio-page">
    <header><h2>作品库</h2><Button onClick={() => go('#/ws')}>＋ 开始创作</Button></header>
    {works.length ? <FilmGrid works={works} /> : <LibraryEmpty icon={Clapperboard} title="还没有作品" hint="点「开始创作」，写下一个想法。制作对话和每一版成片都会留在这里。" />}
  </div></div></section>;
}
