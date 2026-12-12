import { expect, test } from 'bun:test';
import { timeline, indexAt, changeRange } from '../ui/src/work/timeline';
import type { Segment } from '../server/types';

const seg = (id: string, start: number, end: number): Segment =>
  ({ id, src: { start, end }, caption: id, overlays: [], by: { agent: 'manual' } });
const before = timeline([seg('a', 2, 4), seg('b', 5, 8), seg('c', 10, 11)]);

test('seek uses the rendered timeline, not timestamps from the take', () => {
  expect(before.map(s => s.at)).toEqual([0, 2, 5]);
  expect([0, 1.99, 2, 6].map(t => indexAt(before, t))).toEqual([0, 0, 1, 2]);
});

test('comparison finds matching ranges after a split or removal', () => {
  const split = timeline([before[0], seg('b1', 5, 6), seg('b2', 7, 8), before[2]]);
  expect(changeRange(before, split, ['b1', 'b2'])).toEqual({ before: [2, 5], after: [2, 4] });
  expect(changeRange(before, timeline([before[0], before[2]]), [])).toEqual({ before: [2, 5], after: [2, 2] });
  expect(changeRange(before, before, ['a'])).toEqual({ before: [0, 2], after: [0, 2] });
});
