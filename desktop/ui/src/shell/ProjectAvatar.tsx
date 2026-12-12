import type { Project } from '../../../server/types';
import { TYPE_BADGE, TYPE_COLOR } from '../meta';

export function ProjectIcon({ p, size }: { p: Project; size?: number }) {
  return <div className="picon" style={{ background: TYPE_COLOR[p.type], ...(size ? { width: size, height: size } : {}) }}>{[...p.name][0]}</div>;
}

export function ProjectAvatar({ p, badge = true }: { p: Project; badge?: boolean }) {
  return <div className="pav"><ProjectIcon p={p} />{badge && <span className="pbadge">{TYPE_BADGE[p.type]}</span>}</div>;
}
