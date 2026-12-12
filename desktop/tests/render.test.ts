import { beforeAll, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractCover } from '../server/media/cover';
import { probeDuration, probeSize, renderEdit } from '../server/media/render';
import type { Edit, Segment } from '../server/types';
import { makeFixtures } from './fixtures/make-fixtures';

const hasFfmpeg = !!Bun.which('ffmpeg') && !!Bun.which('magick');
const by = { agent: 'claude' as const };
const seg = (id: string, start: number, end: number, extra: Partial<Segment> = {}): Segment =>
  ({ id, src: { start, end }, caption: '', overlays: [], by, ...extra });
let dir = '', fx = { take: '', image: '' };

beforeAll(async () => {
  if (!hasFfmpeg) return;
  dir = mkdtempSync(join(tmpdir(), 'shizhen-render-'));
  fx = await makeFixtures(dir);
});

test.skipIf(!hasFfmpeg)('renders expected duration', async () => {
  const out = join(dir, 'a.mp4');
  await renderEdit({ edit: { segments: [seg('a', 0, 3), seg('b', 5, 9)] }, takePath: fx.take, materials: new Map(), outPath: out });
  expect(Math.abs((await probeDuration(out)) - 7)).toBeLessThan(0.15);
}, 120000);

test.skipIf(!hasFfmpeg)('renders vertical size', async () => {
  const out = join(dir, 'b.mp4');
  await renderEdit({ edit: { segments: [seg('a', 0, 2)] }, takePath: fx.take, materials: new Map(), outPath: out });
  expect(await probeSize(out)).toEqual({ w: 1080, h: 1920 });
}, 120000);

test.skipIf(!hasFfmpeg)('overlay and chinese caption with symbols', async () => {
  const odd = join(dir, "素材 目录's");
  mkdirSync(odd);
  const img = join(odd, 'pic: 1.png');
  copyFileSync(fx.image, img);
  const edit: Edit = { segments: [
    seg('a', 0, 3, { caption: '@今天聊聊「Peek」: 50% 的 bug {真的}', overlays: [{ materialId: 'm1', from: 0.5, to: 2.5, layout: 'pip' }] }),
    seg('b', 4, 6, { caption: '第二段\\N 反斜杠', overlays: [{ materialId: 'm1', from: 0, to: 2, layout: 'full' }] }),
  ] };
  const out = join(dir, 'c.mp4');
  await renderEdit({ edit, takePath: fx.take, materials: new Map([['m1', img]]), outPath: out });
  expect(Math.abs((await probeDuration(out)) - 5)).toBeLessThan(0.15);
  const check = '/tmp/shizhen-render-check';
  mkdirSync(check, { recursive: true });
  for (const t of [1, 2.9, 4]) Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=360:-2', join(check, `t${t}.png`)]);
}, 180000);

test.skipIf(!hasFfmpeg)('extractCover', async () => {
  const out = join(dir, 'cover.jpg');
  await extractCover(fx.take, 2, out);
  expect(existsSync(out)).toBe(true);
  expect(await probeSize(out)).toEqual({ w: 1080, h: 1440 });
}, 60000);

test.skipIf(!hasFfmpeg)('restyle preserves camera and overlay timing', async () => {
  const { styles } = await import('../server/media/style');
  const edit: Edit = { style: styles[1], segments: [
    seg('a', 0, 1, { caption: '开头' }),
    seg('b', 1, 3, { caption: '最后一段', overlays: [{ materialId: 'pic', from: 0, to: 2, layout: 'full' }] }),
  ] };
  const out = join(dir, 'style.mp4');
  await renderEdit({ edit, takePath: fx.take, materials: new Map([['pic', fx.image]]), outPath: out });
  expect(Math.abs((await probeDuration(out)) - 3)).toBeLessThan(0.15);
}, 120000);
