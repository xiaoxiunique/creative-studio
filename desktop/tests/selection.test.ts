import { expect, test } from 'bun:test';
import { frameAt, selectionMention } from '../server/reviewMentions';

test('selections locate first and last frames and use exclusive end times', () => {
  expect(frameAt(-1, 3)).toBe(0);
  expect(frameAt(3, 3)).toBe(89);
  expect(selectionMention('range:29:30', 3)).toMatchObject({ at: 29 / 30, end: 1 });
  expect(selectionMention('range:60:90', 3)).toMatchObject({ at: 2, end: 3 });
  expect(selectionMention('region:90:100:100:200:200', 3)).toBeUndefined();
});
