import { Lock } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';
import { maker } from '../meta';
import type { Shot } from './timeline';

export function SegmentStrip({ shots, active, seek, changed, unchecked, editing, picked }: {
  shots: Shot[]; active: number; seek(t: number): void; changed: string[]; unchecked?: string[]; picked?: number[]; editing?: { id: string; label: string };
}) {
  const { materials } = useStudio();
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => { strip.current?.children[active]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active]);
  return <div className="strip" ref={strip}>
    {shots.map((s, i) => {
      const m = materials.find(item => item.id === (s.original?.materialId ?? s.overlays[0]?.materialId));
      return <button key={s.id} className={'shot in' + (i === active ? ' sel' : '')}
        onClick={() => seek(s.at)} aria-pressed={active === i}>
        <div className="row"><span className="no">{String(i + 1).padStart(2, '0')}</span>
          {editing && s.id !== editing.id ? <span title="锁定"><Lock size={12} aria-label="锁定" /></span> : unchecked?.includes(s.id) ? <span>待核实</span> : changed.includes(s.id) && <span className="changed-label">已改</span>}
          <span className="du">{(s.until - s.at).toFixed(1)} 秒</span></div>
        {m && <div className="shot-image"><MaterialPreview m={m} /></div>}
        <div className="shot-caption">{s.original && s.original.sentence == null ? s.original.kind === 'video' ? '原片 · 保留原声' : '片头原图' : s.caption || '无字幕'}</div>
        <div className="source-tag"><span>{editing?.id === s.id ? '重做中 · ' + editing.label : picked ? '来自 v' + picked[i] : maker(s.by)}</span></div>
      </button>;
    })}
  </div>;
}
