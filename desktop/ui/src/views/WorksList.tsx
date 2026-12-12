import type { Work } from '../../../server/types';
import { CoverThumb } from '../work/CoverThumb';
import { go, jobFor, useStudio } from '../store';
import { workStatus } from '../work/workStatus';
import { fmt, when } from '../meta';

export function FilmGrid({ works }: { works: Work[] }) {
  const s = useStudio();
  return <div className="film-grid">{works.map(w => {
    const v = w.versions.find(v => v.n === w.currentVersion);
    return <button key={w.id} onClick={() => go('#/works/' + w.id)}>
      <div className="film-cover">{v ? <>
        <CoverThumb work={w} version={v} />
        <time>{fmt(v.edit.segments.reduce((t, x) => t + x.src.end - x.src.start, 0))}</time>
      </> : <p>{w.script.slice(0, 75)}</p>}</div>
      <b>{w.title}</b>
      <small>{workStatus(w, jobFor(s.jobs, w.id))} · {when(w.createdAt)}</small>
    </button>;
  })}</div>;
}

export function WorksList() {
  const s = useStudio();
  const works = s.works.filter(w => w.projectId === s.currentId);
  return <section className="view on"><div className="page"><div className="studio-page">
    <header><h2>作品库</h2><button className="btn" onClick={() => go('#/ws')}>＋ 开始创作</button></header>
    {works.length ? <FilmGrid works={works} /> : <div className="empty-ws"><b>从一句话到第一条视频</b>写下想法，确认脚本后制作视频。脚本和成片都会保存在这里。</div>}
  </div></div></section>;
}
