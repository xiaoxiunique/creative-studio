import { expect, test } from 'bun:test';
import { titleLayout } from '../src/work/titleLayout';

test('16:9 uses the available width and fits the title inside the cover', () => {
  const wide = titleLayout(1920, 1080, '一二三四五六七八九十一二三四五六');
  expect(wide.lines).toHaveLength(1);
  expect(wide.width).toBeGreaterThan(1600);
  expect(wide.bottom).toBeLessThan(1080);
  expect(titleLayout(1080, 1440, wide.lines[0]).lines).toHaveLength(2);
});
