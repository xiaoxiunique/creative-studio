import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { segmentOffsets, totalDuration } from '../server/media/edit';
import { transcribe } from '../server/media/transcribe';
import type { Edit, Segment } from '../server/types';

const by = { agent: 'claude' as const };
const seg = (id: string, start: number, end: number, caption = id): Segment =>
  ({ id, src: { start, end }, caption, overlays: [], by });

test('segmentOffsets', () => {
  const e: Edit = { segments: [seg('a', 0, 2), seg('b', 5, 8.5), seg('c', 9, 10)] };
  expect(segmentOffsets(e)).toEqual([0, 2, 5.5]);
  expect(totalDuration(e)).toBe(6.5);
});

test.skipIf(!Bun.which('mlx_whisper'))('transcribe on fixture', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-tts-'));
  const aiff = join(dir, 'x.aiff');
  Bun.spawnSync(['say', '-v', 'Tingting', '今天聊聊预览工具', '-o', aiff]);
  const words = await transcribe(aiff);
  expect(words.map((w) => w.text).join('')).toContain('预览');
  expect(words[0].start).toBeGreaterThanOrEqual(0);
}, 180000);
