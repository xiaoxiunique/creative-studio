import { useStudio } from '../store';
import { MaterialPreview } from '../views/Materials';

export function MaterialPicker({ projectId, ids, change, exclude, filesOnly }: {
  projectId: string; ids: string[]; change(ids: string[]): void; exclude?: string[]; filesOnly?: boolean;
}) {
  const items = useStudio().materials.filter(m => m.projectId === projectId && (!filesOnly || m.file) && !exclude?.includes(m.id));
  if (!items.length) return null;
  return <details className="film-picker">
    <summary>＋ 添加素材{ids.length ? ' · 已选 ' + ids.length + ' 份' : ''}</summary>
    <div>{items.map(m => {
      const n = ids.indexOf(m.id);
      return <button key={m.id} title={m.filename ?? m.text ?? m.capturedAt} aria-label={m.filename ?? m.text ?? m.capturedAt} type="button" aria-pressed={n >= 0}
        onClick={() => change(n < 0 ? [...ids, m.id] : ids.filter(id => id !== m.id))}>
        <MaterialPreview m={m} />
        {n >= 0 && <b>{n + 1}</b>}
      </button>;
    })}</div>
  </details>;
}
