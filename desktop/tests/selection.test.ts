import { expect, test } from 'bun:test';
import { readPlan } from '../server/reviewChat';
import { frameAt, selectedShots, selectionMention } from '../server/reviewMentions';
import type { Version } from '../server/types';

const v = { motion: {}, edit: { segments: ['a','b','c'].map((id, i) =>
  ({ id, src: { start: i, end: i + 1 } })) } } as Version;
const ref = (id: string) => selectionMention(id, 3)!;

test('the first and last frame are reachable, and time spans exclude their end', () => {
  expect(frameAt(-1, 3)).toBe(0);
  expect(frameAt(3, 3)).toBe(89);
  expect(selectedShots(v, [ref('range:29:30'), ref('range:60:90')])).toEqual([
    { id: 'a', windows: [[29,30]], boxes: [] }, { id: 'c', windows: [[0,30]], boxes: [] },
  ]);
  expect(selectionMention('region:90:100:100:200:200', 3)).toBeUndefined();
});

test('a model cannot widen the selected time to the whole film; boxes belong to their own shot', () => {
  const refs = [ref('range:20:35'), ref('region:30:100:200:300:400')];
  expect(selectedShots(v, refs)).toEqual([
    { id: 'a', windows: [[20,30]], boxes: [] },
    { id: 'b', windows: [[0,5]], boxes: [[100,200,300,400]] },
  ]);
  expect(readPlan(v, { kind: 'whole', instruction: '放大' }, refs)).toMatchObject({
    kind: 'shots', shots: [1,2], selections: refs.map(m => m.id),
  });
  expect(readPlan(v, { kind: 'shot', shot: 1, changeCaptions: false, instruction: '放大' }, refs.slice(1)))
    .toMatchObject({ kind: 'shots', shots: [2] });
});
