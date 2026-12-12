import { useState } from 'react';
import type { Job } from '../../../server/types';
import { fileUrl } from '../api';
import './draft-preview.css';

export function DraftPreview({ job, script }: { job?: Job; script: string }) {
  const [index, select] = useState(0);
  const plan = job?.preview;
  if (!job || !plan?.shots.length) return <section className="story-script">
    <h3>视频脚本</h3><p>{script}</p>
  </section>;
  const { shots, concept } = plan;
  const current = Math.min(index, shots.length - 1);
  const shot = shots[current];
  const ready = shots.filter(s => s.frame).length;
  const url = (i: number, kind: string) => fileUrl('/api/jobs/' + job.id + '/preview/' + i + '/' + kind);
  return <section className="draft-preview">
    <header><h3>分镜预览</h3><span>{ready ? ready + ' / ' + shots.length + ' 张画面可看' : '共 ' + shots.length + ' 镜'}</span></header>
    <div className="draft-focus">
      {shot.frame && <img key={current} src={url(current, 'frame')} alt={'第 ' + (current + 1) + ' 镜关键帧'} />}
      <div>
        <small>第 {current + 1} 镜</small>
        <h2>{shot.caption}</h2>
        <p>{shot.visual}</p>
        {shot.voice && <audio key={current} aria-label="试听这句旁白" controls preload="metadata" src={url(current, 'voice')} />}
      </div>
    </div>
    <div className="draft-strip">
      {shots.map((s, i) => <button key={i} aria-pressed={current === i} onClick={e => {
        select(i); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }} title={s.caption}>
        {s.frame && <img loading="lazy" src={url(i, 'frame')} alt="" />}
        <small>{String(i + 1).padStart(2, '0')}</small><span>{s.caption}</span>
      </button>)}
    </div>
    {concept && <div className="draft-concept"><h3>创作构思</h3><p>{concept}</p></div>}
  </section>;
}
