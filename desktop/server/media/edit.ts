import type { Edit, Segment } from '../types';

const segLen = (s: Segment) => s.src.end - s.src.start;

export function segmentOffsets(edit: Edit): number[] {
  const out: number[] = [];
  let t = 0;
  for (const s of edit.segments) { out.push(round(t)); t += segLen(s); }
  return out;
}

export const totalDuration = (edit: Edit) => round(edit.segments.reduce((t, s) => t + segLen(s), 0));
const round = (n: number) => Math.round(n * 1000) / 1000;
