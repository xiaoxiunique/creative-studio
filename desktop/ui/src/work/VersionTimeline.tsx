import type { Version } from '../../../server/types';
import { changes, maker, when } from '../meta';

export function VersionTimeline({ versions, selected, current, select, children }: {
  versions: Version[]; selected: Version; current: number; select(n: number): void; children?: React.ReactNode;
}) {
  return <div className="vtl">
    <span className="vl">版本</span>
    {versions.map(v => <div key={v.n} className="vd">
      <button className={v.n === selected.n ? 'on' : ''} aria-pressed={selected.n === v.n}
        title={[when(v.createdAt), maker(v.by), v.parent ? changes(v) : '第一版', v.note].join(' · ')}
        onClick={() => select(v.n)}>v{v.n}<span className="by">{maker(v.by)}{current === v.n && ' · 当前'}</span></button>
    </div>)}
    {children}
  </div>;
}
