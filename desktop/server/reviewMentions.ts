import type { AssetGroup, Version } from './types';

export type Mention = {
  id: string; name: string; detail: string; box?: number[]; kind: 'range' | 'region' | 'shot' | 'frame' | 'cover' | 'material' | 'text' | 'audio';
  at?: number; end?: number; url?: string;
};

export function frameMention(ms: number): Mention {
  return { id: 'frame:' + ms, name: '画面' + (ms / 1000).toFixed(3) + '秒', detail: '当前帧', kind: 'frame', at: ms / 1000 };
}

// Shared by the picker and the server; only the identifiers travel back from the client.
export function reviewMentions(v: Version, groups: AssetGroup[]): Mention[] {
  let time = 0;
  const shots = v.edit.segments.map((s, i): Mention => {
    const at = time;
    time += s.src.end - s.src.start;
    return { id: 'shot:' + s.id, name: '第' + (i + 1) + '段', kind: 'shot', at, end: time,
      detail: [s.caption, v.motion?.visuals[i]].filter(Boolean).join(' · ') || '无字幕' };
  });
  const assets = groups.flatMap(g => g.items).filter(a => !a.missing);
  const cover = assets.find(a => a.url?.endsWith('/cover'));
  const refs: Mention[] = [{ id: cover ? 'cover' : 'poster', kind: 'cover', name: cover ? '封面' : '封面预览',
    detail: cover ? '已保存的封面' : '第一段中间画面 · 尚未设为封面', url: cover?.url }];
  for (const a of assets) {
    if (!a.materialId && a.kind !== 'audio' && a.kind !== 'text' && !a.url?.endsWith('/take')) continue;
    const name = a.title.replaceAll(' ', '');
    refs.push({ id: a.materialId ? 'material:' + a.materialId : 'asset:' + name, name,
      kind: a.materialId ? 'material' : a.kind === 'audio' ? 'audio' : a.kind === 'text' ? 'text' : 'material',
      detail: [a.text, ...(a.cues ?? []).map(c => c.label + ' ' + c.atSec + '秒')].filter(Boolean).join(' · ').slice(0, 1600),
      at: a.cues?.[0]?.atSec, url: a.kind === 'image' ? a.url : undefined });
  }
  return [...refs.filter(r => r.kind === 'cover' || r.kind === 'material'), ...shots,
    ...refs.filter(r => r.kind === 'text' || r.kind === 'audio')];
}

// Both renderers output 30 fps. Selections use half-open frame intervals and thousandths of the picture.
export function frameAt(seconds: number, duration: number) {
  return Math.max(0, Math.min(Math.round(duration * 30) - 1, Math.floor(seconds * 30 + .0001)));
}

export function selectionMention(id: string, duration: number): Mention | undefined {
  const [kind, ...parts] = id.split(':');
  if (!parts.every(p => /^\d{1,9}$/.test(p))) return;
  const [start, ...box] = parts.map(Number);
  const at = start / 30;
  if (!(start < Math.round(duration * 30))) return;
  if (kind === 'range' && box.length === 1 && box[0] > start && box[0] <= Math.round(duration * 30)) {
    const end = box[0] / 30;
    return { id, kind, at, end, name: at.toFixed(2) + '–' + end.toFixed(2) + '秒', detail: '选中时间段，结束帧不含在内' };
  }
  const [x, y, w, h] = box;
  if (kind === 'region' && box.length === 4 && w && h && x + w <= 1000 && y + h <= 1000)
    return { id, kind, at, box, name: at.toFixed(2) + '秒·' + ['左上','上方','右上','左侧','中央','右侧','左下','下方','右下'][
      Math.floor((y + h / 2) * 3 / 1000) * 3 + Math.floor((x + w / 2) * 3 / 1000)],
      detail: '橙框位置：左、上、宽、高分别为画面的 ' + box.map(n => n / 10 + '%').join('、') };
}

export type ShotSelection = { id: string; windows?: number[][]; boxes?: number[][] };

export function selectedShots(v: Version, selections: Mention[]) {
  const ranges = selections.filter(m => m.kind === 'range');
  const targets: ShotSelection[] = [];
  let t = 0;
  for (const s of v.edit.segments) {
    const first = Math.round(t * 30);
    t += s.src.end - s.src.start;
    const end = Math.round(t * 30);
    const windows = ranges.map(m => [Math.max(first, Math.round(m.at! * 30)) - first,
      Math.min(end, Math.round(m.end! * 30)) - first]).filter(([a, b]) => a < b);
    const boxes = selections.filter(m => m.box && Math.round(m.at! * 30) >= first && Math.round(m.at! * 30) < end).map(m => m.box!);
    if (ranges.length ? windows.length : boxes.length)
      targets.push({ id: s.id, windows, boxes });
  }
  return targets;
}
