import { useEffect, useState } from 'react';
import { fmt } from '../meta';
import { go, useStudio } from '../store';
import { videoActivity } from './activity';
import './activity.css';

export function VideoActivity() {
  const s = useStudio();
  const [now, setNow] = useState(Date.now);
  const [selected, select] = useState('');
  const [seen, setSeen] = useState<string[]>([]);
  const recent = videoActivity(Object.values(s.jobs), s.works, now)
    .filter(item => item.active || !seen.includes(item.job.id));
  const items = recent[0]?.active ? recent.filter(item => item.active) : recent;
  const index = Math.max(0, items.findIndex(item => item.job.id === selected));
  const item = items[index];
  useEffect(() => {
    if (!items.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [items.length]);
  if (!item) return null;
  const { work, job, title, detail, active, progress } = item;
  const elapsed = Math.max(0, (now - Date.parse(job.createdAt)) / 1000);
  const open = () => {
    if (!active) setSeen(ids => [...ids, job.id]);
    if (s.currentId !== work.projectId) s.setCurrent(work.projectId);
    go('#/works/' + work.id);
  };
  return <div className={'video-activity ' + job.status}>
    <button className="activity-open" onClick={open} title={work.title + ' · ' + (active ? '打开作品' : detail)}>
      <span className="activity-head"><i aria-hidden="true" />{title}
        {active && <time>{fmt(elapsed)}</time>}
      </span>
      <strong>{work.title}</strong>
      <span className="activity-detail" aria-live="polite">
        {progress && job.status === 'running' && <b>{progress.step + 1}/{progress.steps.length}</b>}
        {detail}<span aria-hidden="true">›</span>
      </span>
      {progress && job.status === 'running' && <span className="activity-steps" aria-hidden="true">
        {progress.steps.map((step, i) => <i key={step} className={i < progress.step ? 'past' : i === progress.step ? 'live' : ''} />)}
      </span>}
    </button>
    {items.length > 1 && <button className="activity-next" onClick={() => select(items[(index + 1) % items.length].job.id)}>
      {index + 1} / {items.length}　下一条 ↓
    </button>}
  </div>;
}
