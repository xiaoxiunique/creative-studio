import { expect, test } from 'bun:test';
import { coverPreviewRect } from '../src/renderer/src/creation/coverPreview';

const row = { right: 310, top: 370, height: 60 };

test('项目封面在行右侧居中，横图、竖图保持原比例', () => {
  expect(coverPreviewRect(row, 3 / 4, 800)).toEqual({ left: 334, top: 200, width: 300, height: 400 });
  expect(coverPreviewRect(row, 16 / 9, 800)).toEqual({ left: 334, top: 310, width: 320, height: 180 });
});

test('靠近窗口上下边缘时整张封面留在窗口内', () => {
  expect(coverPreviewRect({ ...row, top: 10 }, 3 / 4, 600).top).toBe(16);
  const bottom = coverPreviewRect({ ...row, top: 550 }, 3 / 4, 600);
  expect(bottom.height).toBe(360);
  expect(bottom.top + bottom.height).toBe(584);
});
