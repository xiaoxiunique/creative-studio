import type { Segment } from '../../../server/types';

export function timeline(segments: Segment[]) {
  let offset = 0;
  return segments.map((s) => {
    const at = Math.round(offset * 1000) / 1000;
    offset += s.src.end - s.src.start;
    return { ...s, at, until: Math.round(offset * 1000) / 1000 };
  });
}
export type Shot = ReturnType<typeof timeline>[number];
export const indexAt = (shots: Shot[], time: number) => Math.max(0, shots.findLastIndex((s) => s.at <= time));

// A revision can replace one shot with several, or remove it entirely.
// Use the unchanged neighbours as anchors on both versions.
export function changeRange(before: Shot[], after: Shot[], changed: string[]) {
  const same = (a: Shot, b: Shot) => a.id === b.id && !changed.includes(a.id);
  const limit = Math.min(before.length, after.length);
  let first = 0, tail = 0;
  while (first < limit && same(before[first], after[first])) first++;
  while (tail < limit - first && same(before.at(-1 - tail)!, after.at(-1 - tail)!)) tail++;
  const span = (list: Shot[]) => {
    const end = list.at(-1)!.until;
    return [list[first]?.at ?? end, list[list.length - tail]?.at ?? end];
  };
  return { before: span(before), after: span(after) };
}

export function sourceMatch(shot: Segment, candidates: Segment[]) {
  const hits = candidates.filter(old => {
    if (Math.abs(old.src.start - shot.src.start) > .001 || Math.abs(old.src.end - shot.src.end) > .001) return false;
    if (old.sourceId || shot.sourceId) return !!shot.sourceId && old.sourceId === shot.sourceId;
    return !!shot.original && old.original?.materialId === shot.original.materialId &&
      old.original.start === shot.original.start && old.original.end === shot.original.end;
  });
  return hits.length === 1 ? hits[0] : undefined;
}
