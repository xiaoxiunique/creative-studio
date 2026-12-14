import { Images, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Material, MaterialDayGroup, MaterialGroupsResult } from '../../../server/types';
import { api } from '../api';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { attachmentName, fmt } from '../meta';
import { Sheet } from '../shell/Sheet';
import { useStudio } from '../store';
import { MaterialPreview, StageBadge } from '../views/Materials';
import { uploadFiles } from '../views/uploadFiles';
import './material-picker.css';

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'photo', label: '照片' },
  { key: 'video', label: '视频' },
  { key: 'voice', label: '语音' },
  { key: 'note', label: '随记' },
  { key: 'link', label: '链接' },
] as const;
type FilterKey = typeof FILTERS[number]['key'];

type DayBlock = { date: string; groups: { name: string; items: Material[] }[] };

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '未知日期' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function dayLabel(date: string) {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  if (date === localDay(now.toISOString())) return '今天';
  if (date === localDay(yesterday.toISOString())) return '昨天';
  return `${m}月${d}日 ${WEEK[new Date(y, m - 1, d).getDay()]}`;
}

const inFilter = (m: Material, filter: FilterKey) =>
  filter === 'all' || (filter === 'photo' ? m.kind === 'photo' || m.kind === 'screenshot' : m.kind === filter);

function fallbackGroups(list: Material[]) {
  return [
    { name: '照片', items: list.filter(m => m.kind === 'photo' || m.kind === 'screenshot') },
    { name: '视频', items: list.filter(m => m.kind === 'video') },
    { name: '语音', items: list.filter(m => m.kind === 'voice') },
    { name: '随记', items: list.filter(m => m.kind === 'note') },
    { name: '链接', items: list.filter(m => m.kind === 'link') },
  ].filter(group => group.items.length);
}

function fallbackDays(list: Material[]): DayBlock[] {
  const days = new Map<string, Material[]>();
  for (const m of list) {
    const date = localDay(m.capturedAt);
    const items = days.get(date) ?? [];
    items.push(m);
    days.set(date, items);
  }
  return [...days.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, items]) => ({ date, groups: fallbackGroups(items) }));
}

function fromApi(days: MaterialDayGroup[], items: Material[], keep: (m: Material) => boolean): DayBlock[] {
  const byId = new Map(items.map(m => [m.id, m]));
  const seen = new Set<string>();
  return days.flatMap(day => {
    const groups = day.categories.flatMap(category => {
      const list: Material[] = [];
      for (const id of category.materialIds) {
        const m = byId.get(id);
        if (!m || seen.has(id) || !keep(m)) continue;
        seen.add(id);
        list.push(m);
      }
      return list.length ? [{ name: category.name, items: list }] : [];
    });
    return groups.length ? [{ date: day.date, groups }] : [];
  });
}

export function MaterialPicker({ projectId, ids, change, exclude }: {
  projectId: string; ids: string[]; change(ids: string[]): void; exclude?: string[];
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    window.setTimeout(() => {
      const host = trigger.current?.closest('.composer, .chat-compose, .review-compose, .live-chat');
      const field = host?.querySelector<HTMLElement>('textarea, input:not([type=file]):not([type=hidden])');
      (field ?? trigger.current)?.focus();
    }, 0);
  };
  return <div className="film-picker mp-trigger-wrap">
    <button ref={trigger} type="button" className="mp-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      ＋ 添加素材{ids.length > 0 && <span>已选 {ids.length} 份</span>}
    </button>
    {open && <PickerDialog projectId={projectId} selected={ids} exclude={exclude}
      commit={next => { change(next); close(); }} onClose={close} />}
  </div>;
}

function PickerDialog({ projectId, selected, exclude, commit, onClose }: {
  projectId: string; selected: string[]; exclude?: string[]; commit(ids: string[]): void; onClose(): void;
}) {
  const studio = useStudio();
  const [draft, select] = useState(selected);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');
  const [days, setDays] = useState<MaterialDayGroup[]>();
  const [revision, reload] = useState(0);
  const [uploading, upload] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);

  const items = useMemo(() => {
    const blocked = new Set(exclude ?? []);
    return studio.materials.filter(m => m.projectId === projectId && !blocked.has(m.id));
  }, [studio.materials, projectId, exclude]);
  const hasProjectMaterials = useMemo(
    () => studio.materials.some(m => m.projectId === projectId),
    [studio.materials, projectId]);

  useEffect(() => {
    let live = true;
    const tzOffset = -new Date().getTimezoneOffset();
    api.get<MaterialGroupsResult>(`/api/materials/groups?projectId=${encodeURIComponent(projectId)}&tzOffset=${tzOffset}`)
      .then(result => { if (live) setDays(result.days); })
      .catch(() => { if (live) setDays(undefined); });
    return () => { live = false; };
  }, [projectId, revision]);

  useEffect(() => {
    const timer = window.setTimeout(() => search.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, []);

  const counts = useMemo(() => {
    const count = (key: FilterKey) => items.filter(m => inFilter(m, key)).length;
    return Object.fromEntries(FILTERS.map(f => [f.key, count(f.key)])) as Record<FilterKey, number>;
  }, [items]);

  const blocks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const keep = (m: Material) => inFilter(m, filter) && (!needle ||
      (m.filename ?? '').toLowerCase().includes(needle) ||
      (m.text ?? '').toLowerCase().includes(needle) ||
      (m.understanding ?? '').toLowerCase().includes(needle));
    if (!days?.length) return fallbackDays(items.filter(keep));
    return fromApi(days, items, keep);
  }, [days, items, filter, query]);

  const toggle = (id: string) => select(list => list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  const filtered = filter !== 'all' || !!query.trim();
  const clearFilters = () => { setFilter('all'); setQuery(''); };

  const addFiles = async (files: FileList) => {
    if (!files.length || uploading) return;
    upload(true);
    try {
      const added = await uploadFiles(files, projectId);
      select(list => [...list, ...added.map(m => m.id).filter(id => !list.includes(id))]);
      await studio.refresh();
      reload(n => n + 1);
    } catch (e) { studio.toast((e as Error).message); }
    finally { upload(false); }
  };

  const move = (current: HTMLElement, key: string) => {
    const cells = [...(body.current?.querySelectorAll<HTMLElement>('[data-mp-cell]') ?? [])];
    const index = cells.indexOf(current);
    if (index < 0) return;
    const grid = current.closest('.mp-grid');
    const rowTop = current.offsetTop;
    const columns = grid ? Math.max(1, [...grid.querySelectorAll<HTMLElement>('[data-mp-cell]')]
      .filter(cell => cell.offsetTop === rowTop).length) : 1;
    const next = key === 'ArrowLeft' ? Math.max(0, index - 1)
      : key === 'ArrowRight' ? Math.min(cells.length - 1, index + 1)
        : key === 'ArrowUp' ? Math.max(0, index - columns)
          : Math.min(cells.length - 1, index + columns);
    cells[next]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      if ((e.target as HTMLElement).closest('button:not([data-mp-cell])')) return;
      e.preventDefault();
      if (draft.length) commit(draft);
      return;
    }
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-mp-cell]');
    if (!cell) return;
    if (e.key === ' ') {
      e.preventDefault();
      toggle(cell.dataset.mpCell!);
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      move(cell, e.key);
    }
  };

  return <Sheet label="添加素材" width={860} onClose={onClose} className="mp-sheet">
    <div className="mp-shell" onKeyDown={onKeyDown}>
      <header className="mp-head">
        <h3>添加素材</h3>
        <div className="mp-tabs" role="group" aria-label="素材类别">
          {FILTERS.filter(f => f.key === filter || counts[f.key] > 0 || FILTERS[0].key === f.key).map(f => <button key={f.key} type="button" className="mp-tab" aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}>{f.label}<span>{counts[f.key]}</span></button>)}
        </div>
        <div className="mp-search">
          <Search size={15} aria-hidden="true" />
          <Input ref={search} aria-label="搜索素材" placeholder="搜索文件名、内容或助手的理解"
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </header>
      <div className="mp-body" ref={body}>
        {!items.length ? (hasProjectMaterials ? <div className="mp-empty">
          <b>没有可添加的素材</b>
        </div> : <div className="mp-empty">
          <Images size={26} aria-hidden="true" />
          <b>这个项目还没有素材</b>
          <p>从手机同步，或把照片、视频和录音导入进来。</p>
          <Button asChild size="sm" disabled={uploading}><label>
            {uploading ? '正在导入…' : '导入本地素材'}
            <input type="file" hidden multiple onChange={e => {
              const files = e.target.files;
              if (files) void addFiles(files);
              e.target.value = '';
            }} />
          </label></Button>
        </div>) : !blocks.length ? <div className="mp-empty">
          <b>没有匹配的素材</b>
          {filtered && <Button size="sm" variant="outline" onClick={clearFilters}>清除筛选</Button>}
        </div> : blocks.map(day => <section className="mp-day" key={day.date}>
          <h4>{dayLabel(day.date)}</h4>
          {day.groups.map(group => <div className="mp-group" key={group.name}>
            <h5>{group.name}<span>{group.items.length}</span></h5>
            <div className="mp-grid">
              {group.items.map(m => {
                const n = draft.indexOf(m.id);
                const name = m.filename && !/^[a-f0-9-]{36}\./i.test(m.filename) ? m.filename : attachmentName(m);
                const duration = (m.kind === 'video' || m.kind === 'voice') && m.duration && m.duration > 0 ? fmt(m.duration) : undefined;
                return <div className={'mp-card' + (n >= 0 ? ' on' : '')} key={m.id}>
                  <button type="button" data-mp-cell={m.id} aria-pressed={n >= 0} aria-label={name} title={name}
                    onClick={() => toggle(m.id)}>
                    <span className="mp-thumb">
                      <MaterialPreview m={m} lazy />
                      <StageBadge m={m} />
                      {duration && <span className="mp-dur">{duration}</span>}
                    </span>
                    <span className="mp-name">{name}</span>
                    {n >= 0 && <b className="mp-num">{n + 1}</b>}
                  </button>
                  {m.understanding && <span className="mp-tip" aria-hidden="true">{m.understanding.length > 60 ? m.understanding.slice(0, 60) + '…' : m.understanding}</span>}
                </div>;
              })}
            </div>
          </div>)}
        </section>)}
      </div>
      <footer className="mp-foot">
        <span className="mp-count">已选 {draft.length} 份</span>
        {draft.length > 0 && <Button size="xs" variant="ghost" onClick={() => select([])}>清空</Button>}
        <span className="mp-spacer" />
        <Button size="sm" variant="ghost" onClick={onClose}>取消</Button>
        <Button size="sm" disabled={!draft.length} onClick={() => commit(draft)}>添加</Button>
      </footer>
    </div>
  </Sheet>;
}
