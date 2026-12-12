import { newId } from '../ids';
import type { Edit, Maker, Segment, Word } from '../types';

const PAUSE = 0.6;
const PAD = 0.08;
const FILLERS = new Set(['嗯', '呃', '啊', '那个']);

export function parseEdit(raw: unknown, ctx: { takeDuration: number; materialIds: Set<string> }): Edit {
  const segs = (raw as any)?.segments;
  if (!Array.isArray(segs) || segs.length === 0) throw new Error('剪辑单里至少要有 1 段');
  const ids = new Set<string>();
  const out: Segment[] = segs.map((s: any, i: number) => {
    const at = `第 ${i + 1} 段`;
    if (typeof s?.id !== 'string' || !s.id) throw new Error(`${at}：缺少 id`);
    if (ids.has(s.id)) throw new Error(`${at}：id ${s.id} 重复`);
    ids.add(s.id);
    const start = Number(s.src?.start), end = Number(s.src?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${at}：src.start / src.end 必须是数字`);
    if (start < 0) throw new Error(`${at}：src.start 不能小于 0`);
    if (end > ctx.takeDuration + 0.01) throw new Error(`${at}：src.end 超过原片长度 ${ctx.takeDuration} 秒`);
    if (end <= start) throw new Error(`${at}：src.end 必须大于 src.start`);
    if (typeof s.caption !== 'string') throw new Error(`${at}：caption 必须是字符串`);
    const len = end - start;
    const overlays = (s.overlays ?? []).map((o: any, j: number) => {
      const oat = `${at}第 ${j + 1} 个插入画面`;
      if (!ctx.materialIds.has(o?.materialId)) throw new Error(`${oat}：素材 ${o?.materialId} 不存在`);
      const from = Number(o.from), to = Number(o.to);
      if (!(from >= 0 && to > from && to <= len + 0.01)) throw new Error(`${oat}：from/to 要在 0 到 ${len.toFixed(2)} 秒之间`);
      return { materialId: o.materialId, from, to: Math.min(to, len), layout: o.layout === 'full' ? 'full' : 'pip' };
    });
    return { id: s.id, src: { start, end: Math.min(end, ctx.takeDuration) }, caption: s.caption, overlays, by: s.by ?? { agent: 'manual' } };
  });
  return { segments: out };
}

const segLen = (s: Segment) => s.src.end - s.src.start;

export function segmentOffsets(edit: Edit): number[] {
  const out: number[] = [];
  let t = 0;
  for (const s of edit.segments) { out.push(round(t)); t += segLen(s); }
  return out;
}

export const totalDuration = (edit: Edit) => round(edit.segments.reduce((t, s) => t + segLen(s), 0));
const round = (n: number) => Math.round(n * 1000) / 1000;

export function draftEdit(words: Word[], by: Maker): Edit {
  const groups: Word[][] = [];
  for (const w of words) {
    const last = groups.at(-1);
    if (last && w.start - last.at(-1)!.end <= PAUSE) last.push(w); else groups.push([w]);
  }
  const segments = groups
    .filter((g) => !(g.length === 1 && FILLERS.has(g[0].text.trim())))
    .map((g) => ({
      id: newId('seg'),
      src: { start: round(Math.max(0, g[0].start - PAD)), end: round(g.at(-1)!.end + PAD) },
      caption: g.map((w) => w.text).join('').trim(),
      overlays: [],
      by,
    }));
  return { segments };
}

/** Untouched segments must stay identical (ignoring `by`) and in order; new segments may only take the place of allowed ones. */
export function assertOnlyChanged(prev: Edit, next: Edit, allowed: string[]): void {
  const allow = new Set(allowed);
  const prevIds = new Set(prev.segments.map((s) => s.id));
  const untouched = prev.segments.filter((s) => !allow.has(s.id));
  const untouchedIds = new Set(untouched.map((s) => s.id));
  const bad = new Set<string>();

  const tokens = (segs: Segment[], keep: (s: Segment) => boolean) => {
    const t: string[] = [];
    for (const s of segs) {
      const tok = keep(s) ? s.id : '*';
      if (!(tok === '*' && t.at(-1) === '*')) t.push(tok);
    }
    return t;
  };
  const prevTok = tokens(prev.segments, (s) => !allow.has(s.id));
  const nextTok = tokens(next.segments, (s) => untouchedIds.has(s.id));

  for (const s of untouched) {
    const n = next.segments.filter((x) => x.id === s.id);
    if (n.length !== 1 || !sameContent(s, n[0])) bad.add(s.id);
  }
  // order of kept segments
  const keptPrev = prevTok.filter((t) => t !== '*'), keptNext = nextTok.filter((t) => t !== '*');
  if (keptPrev.join() !== keptNext.join()) keptPrev.forEach((id, i) => { if (keptNext[i] !== id) bad.add(id); });
  // new segments only where an allowed one used to be
  let i = 0;
  for (const t of nextTok) {
    while (i < prevTok.length && prevTok[i] === '*' && t !== '*') i++;
    if (t === '*') {
      if (prevTok[i] !== '*') next.segments.filter((s) => !untouchedIds.has(s.id) && !prevIds.has(s.id)).forEach((s) => bad.add(s.id));
      else i++;
    } else if (prevTok[i] === t) i++;
  }
  if (bad.size) throw new Error(`Agent 改动了不该改的片段：${[...bad].join('、')}`);
}

function sameContent(a: Segment, b: Segment): boolean {
  const strip = ({ by, ...rest }: Segment) => rest;
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}
