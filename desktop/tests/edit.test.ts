import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertOnlyChanged, draftEdit, parseEdit, segmentOffsets, totalDuration } from '../server/media/edit';
import { transcribe } from '../server/media/transcribe';
import type { Edit, Segment } from '../server/types';

const by = { agent: 'claude' as const };
const seg = (id: string, start: number, end: number, caption = id): Segment =>
  ({ id, src: { start, end }, caption, overlays: [], by });

test('parseEdit rejects out of range', () => {
  expect(() => parseEdit({ segments: [seg('a', 2, 12)] }, { takeDuration: 10, materialIds: new Set() }))
    .toThrow(/第 1 段.*超过原片长度/);
});

test('parseEdit rejects unknown material', () => {
  const s = { ...seg('a', 0, 3), overlays: [{ materialId: 'mat_none', from: 0, to: 1, layout: 'pip' }] };
  expect(() => parseEdit({ segments: [s] }, { takeDuration: 10, materialIds: new Set(['mat_x']) })).toThrow('mat_none');
});

test('parseEdit accepts valid edit', () => {
  const s = { ...seg('a', 0, 3), overlays: [{ materialId: 'mat_x', from: 0.5, to: 2, layout: 'full' }] };
  const e = parseEdit({ segments: [s] }, { takeDuration: 10, materialIds: new Set(['mat_x']) });
  expect(e.segments[0].overlays[0].materialId).toBe('mat_x');
});

test('segmentOffsets', () => {
  const e: Edit = { segments: [seg('a', 0, 2), seg('b', 5, 8.5), seg('c', 9, 10)] };
  expect(segmentOffsets(e)).toEqual([0, 2, 5.5]);
  expect(totalDuration(e)).toBe(6.5);
});

test('draftEdit splits on pauses and drops fillers', () => {
  const e = draftEdit([
    { text: '今天', start: 0, end: 0.4 }, { text: '我们', start: 0.45, end: 0.8 },
    { text: '嗯', start: 1.6, end: 1.8 }, { text: '聊聊', start: 2.6, end: 3.0 }], by);
  expect(e.segments.map((s) => s.caption)).toEqual(['今天我们', '聊聊']);
  expect(e.segments[0].src.start).toBe(0);
  expect(e.segments[0].src.end).toBeCloseTo(0.88, 5);
});

const abc: Edit = { segments: [seg('a', 0, 2), seg('b', 2, 4), seg('c', 4, 6)] };

test('assertOnlyChanged allows target', () => {
  expect(() => assertOnlyChanged(abc, { segments: [seg('a', 0, 2), seg('b2', 2, 3.5), seg('c', 4, 6)] }, ['b'])).not.toThrow();
});

test('assertOnlyChanged rejects others', () => {
  expect(() => assertOnlyChanged(abc, { segments: [seg('a', 0, 2, '改了'), seg('b2', 2, 3.5), seg('c', 4, 6)] }, ['b']))
    .toThrow(/不该改的片段.*a/);
});

test('assertOnlyChanged allows split', () => {
  expect(() => assertOnlyChanged(abc, { segments: [seg('a', 0, 2), seg('b1', 2, 3), seg('b2', 3, 4), seg('c', 4, 6)] }, ['b'])).not.toThrow();
});

test('assertOnlyChanged rejects reorder', () => {
  expect(() => assertOnlyChanged(abc, { segments: [seg('c', 4, 6), seg('b', 2, 4), seg('a', 0, 2)] }, ['b'])).toThrow('不该改的片段');
});

test.skipIf(!Bun.which('mlx_whisper'))('transcribe on fixture', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-tts-'));
  const aiff = join(dir, 'x.aiff');
  Bun.spawnSync(['say', '-v', 'Tingting', '今天聊聊预览工具', '-o', aiff]);
  const words = await transcribe(aiff);
  expect(words.map((w) => w.text).join('')).toContain('预览');
  expect(words[0].start).toBeGreaterThanOrEqual(0);
}, 180000);

test('assertOnlyChanged rejects new segment outside target', () => {
  expect(() => assertOnlyChanged(abc, { segments: [seg('x', 0, 1), seg('a', 0, 2), seg('b2', 2, 3.5), seg('c', 4, 6)] }, ['b']))
    .toThrow('不该改的片段');
});
