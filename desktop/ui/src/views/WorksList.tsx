import { Badge } from '../components/ui/badge';
import { LibraryEmpty } from '../components/LibraryEmpty';
import { Clapperboard } from 'lucide-react';
import { Button } from '../components/ui/button';
import type { Work } from '../../../server/types';
import { CoverThumb } from '../work/CoverThumb';
import { api, fileUrl } from '../api';
import { go, jobFor, useStudio } from '../store';
import { workStatus } from '../work/workStatus';
import { fmt, when } from '../meta';

const finished = (status?: string) => status === 'failed' || status === 'interrupted' || status === 'cancelled';

export function FilmGrid({ works }: { works: Work[] }) {
  const s = useStudio();
  const retry = async (id: string) => {
    try { await api.post('/api/works/' + id + '/retry', {}); await s.refresh(); }
    catch (e) { s.toast((e as Error).message); }
  };
  return <div className="film-grid">{works.map(w => {
    const job = jobFor(s.jobs, w.id);
    const v = w.versions.find(v => v.n === w.currentVersion);
    const active = job?.status === 'running' || job?.status === 'queued';
    const badge = job?.status === 'running' ? '制作中' + (job.stage ? ' · ' + job.stage.label : '')
      : job?.status === 'queued' ? '排队中' : job?.status === 'interrupted' ? '被中断'
      : job?.status === 'cancelled' ? '已取消' : job?.status === 'failed' ? '制作失败' : '';
    return <div key={w.id} className="film-item">
      <button className="film-open" onClick={() => go('#/chat/' + (w.conversationId ?? w.id) + '?focus=' + w.id)}>
        <div className="film-cover">
          {(badge || !v) && <Badge variant={job?.status === 'failed' ? 'destructive' : 'secondary'}>
            {badge || '待制作'}
          </Badge>}
          {job?.status === 'running' && job.preview
            ? <img src={fileUrl('/api/jobs/' + job.id + '/preview?p=' + encodeURIComponent(job.preview))} alt="最新预览" />
            : v ? <>
              <CoverThumb work={w} version={v} />
              <time>{fmt(v.edit.segments.reduce((t, x) => t + x.src.end - x.src.start, 0))}</time>
            </> : <p>{w.script.slice(0, 75)}</p>}
        </div>
        <b>{w.title}</b>
        <small>{workStatus(w, job)} · {when(w.createdAt)}</small>
        {active && job?.stage && <div className="film-steps" aria-hidden="true">
          {Array.from({ length: job.stage.total }, (_, i) => <i key={i} className={i < job.stage!.step ? 'done' : i === job.stage!.step ? 'active' : ''} />)}
        </div>}
      </button>
      {finished(job?.status) && <Button className="film-retry" variant="outline" size="xs" onClick={() => retry(w.id)}>重新制作</Button>}
    </div>;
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
