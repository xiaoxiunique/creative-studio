import { Clapperboard, Film, Play } from 'lucide-react';
import type { Version } from '../../../../server/types';
import { api, fileUrl } from '../../api';
import { Button } from '../../components/ui/button';
import { changes, fmt, when } from '../../meta';
import { go, jobFor, useStudio } from '../../store';
import { workStatus } from '../../work/workStatus';

const duration = (v?: Version) => v ? v.edit.segments.reduce((total, s) => total + s.src.end - s.src.start, 0) : 0;

/** 提议开工后原地留下的作品卡：阶段、进度、预览和成片入口都在这里。 */
export function WorkCard({ workId }: { workId: string }) {
  const s = useStudio();
  const work = s.works.find(w => w.id === workId);
  if (!work) return <div className="work-card"><Clapperboard size={20} /><div className="work-card-main">
    <b>作品正在同步</b><p>稍后会出现在这个对话里。</p></div></div>;
  const job = jobFor(s.jobs, work.id);
  const version = work.versions.find(v => v.n === work.currentVersion);
  const active = job?.status === 'running' || job?.status === 'queued';
  const question = job?.log.findLast(line => line.startsWith('等你回复：'));
  const failed = !!job && ['failed', 'interrupted', 'cancelled'].includes(job.status);
  const retry = async () => {
    try { await api.post('/api/works/' + work.id + '/retry', {}); await s.refresh(); }
    catch (e) { s.toast((e as Error).message); }
  };
  const preview = active && job?.preview
    ? fileUrl('/api/jobs/' + job.id + '/preview?p=' + encodeURIComponent(job.preview)) : undefined;
  return <div className="work-card" id={'work-' + work.id} data-work={work.id}>
    <div className="work-card-thumb">
      {preview ? <img src={preview} alt="最新预览" />
        : version ? <img src={fileUrl('/api/works/' + work.id + '/versions/' + version.n + '/cover')} alt="封面" />
        : <Clapperboard size={22} />}
      {version && !active && <span className="work-card-play"><Play size={13} fill="currentColor" /></span>}
    </div>
    <div className="work-card-main">
      <b>{work.title}</b>
      <p className={failed ? 'bad' : ''}>{workStatus(work, job)}</p>
      {active && job?.stage && <div className="film-steps" aria-hidden="true">
        {Array.from({ length: job.stage.total }, (_, i) =>
          <i key={i} className={i < job.stage!.step ? 'done' : i === job.stage!.step ? 'active' : ''} />)}
      </div>}
      {question && <p className="work-card-question">{question.replace(/^等你回复：/, '')}</p>}
      {version && <small>v{version.n} · {fmt(duration(version))} · {when(version.createdAt)}</small>}
    </div>
    <div className="work-card-actions">
      {version && <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id)}>
        <Film />审片</Button>}
      {version && work.preparedVersion === work.currentVersion &&
        <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id + '?publish')}>发布包</Button>}
      {failed && <Button size="sm" variant="outline" onClick={retry}>重新制作</Button>}
    </div>
  </div>;
}

/** 每出一个新版本，时间线里留一张卡：第几版、改了什么、多久。 */
export function VersionCard({ workId, n }: { workId: string; n: number }) {
  const work = useStudio().works.find(w => w.id === workId);
  const version = work?.versions.find(v => v.n === n);
  if (!work || !version) return null;
  return <div className="version-card" id={`version-${work.id}-${n}`}>
    <div className="version-card-thumb"><img src={fileUrl('/api/works/' + work.id + '/versions/' + version.n + '/cover')} alt="v" /></div>
    <div className="version-card-main">
      <b>v{n} · {work.title}</b>
      <p>{changes(version) || '成片已就绪'}</p>
      <small>{fmt(duration(version))} · {when(version.createdAt)}</small>
    </div>
    <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id + '?v=' + n)}>审片</Button>
  </div>;
}
