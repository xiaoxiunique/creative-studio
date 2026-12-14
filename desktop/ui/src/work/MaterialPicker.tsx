import { Disclosure } from '../components/Disclosure';
import { attachmentName } from '../meta';
import { useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';

export function MaterialPicker({ projectId, ids, change, exclude }: {
  projectId: string; ids: string[]; change(ids: string[]): void; exclude?: string[];
}) {
  const items = useStudio().materials.filter(m => m.projectId === projectId && !exclude?.includes(m.id));
  if (!items.length) return null;
  return <Disclosure className="film-picker" title={'＋ 添加素材' + (ids.length ? ' · 已选 ' + ids.length + ' 份' : '')}>
    <div>{items.map(m => {
      const n = ids.indexOf(m.id);
      const label = m.filename && !/^[a-f0-9-]{36}\./i.test(m.filename) ? m.filename : attachmentName(m);
      return <button key={m.id} title={label} aria-label={label} type="button" aria-pressed={n >= 0}
        onClick={() => change(n < 0 ? [...ids, m.id] : ids.filter(id => id !== m.id))}>
        <MaterialPreview m={m} />
        {n >= 0 && <b>{n + 1}</b>}
      </button>;
    })}</div>
  </Disclosure>;
}
