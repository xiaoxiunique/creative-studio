import { go, useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';
import { maker } from '../meta';
import type { Shot } from './timeline';

export function Provenance({ shot, index }: { shot: Shot; index: number }) {
  const { materials } = useStudio();
  return <div className="panel">
    <div className="pt">第 {index + 1} 段<span className="r muted">{maker(shot.by)}</span></div>
    <p className="pd">原片 {shot.src.start.toFixed(2)} – {shot.src.end.toFixed(2)} 秒</p>
    <div className="quote">{shot.caption || '这段没有字幕'}</div>
    {shot.overlays.map((o, i) => {
      const m = materials.find(item => item.id === o.materialId);
      return m && <button key={i} className="prov" onClick={() => go('#/lib?focus=' + m.id)}>
        <div className="th"><MaterialPreview m={m} /></div>
        <div><div className="k">{o.layout === 'full' ? '全屏画面' : '画中画'}</div>
          <div className="v">本段 {o.from.toFixed(1)} – {o.to.toFixed(1)} 秒</div></div>
        <span className="go">看素材 →</span>
      </button>;
    })}
  </div>;
}
