import { beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { freshHome } from './helpers';
import { home } from '../server/paths';
import { checkShots, delivery, stageMaterials } from '../server/production/agentFilm';
import { saveMaterialText, saveMaterialFile } from '../server/materials';

beforeEach(freshHome);
const shot = { start: 0, end: 2, description: '原声' };
test('shot ranges cover exactly the film and contain descriptions', () => {
  expect(checkShots([shot], 2)).toEqual([shot]);
  for (const invalid of [[], [null], [{...shot, end: 1}], [{...shot, start: -1}], [{...shot, description: ''}],
    [shot, {...shot, start: 1, end: 3}], [shot, {...shot, start: 2.2, end: 3}]]) {
    expect(() => checkShots(invalid, invalid.length === 2 ? 3 : 2)).toThrow('shots.json');
  }
});
test('missing and broken agent output names the offending file', async () => {
  const dir = join(home(), 'out');
  mkdirSync(dir);
  await expect(delivery(dir)).rejects.toThrow('video.mp4');
  writeFileSync(join(dir, 'video.mp4'), 'not a video');
  await expect(delivery(dir)).rejects.toThrow('shots.json');
  writeFileSync(join(dir, 'shots.json'), '[oops');
  await expect(delivery(dir)).rejects.toThrow('shots.json');
  writeFileSync(join(dir, 'shots.json'), JSON.stringify([shot]));
  await expect(delivery(dir)).rejects.toThrow('video.mp4');
});
test('stages just the chosen note and photo, ordered and isolated by project', async () => {
  const base = { projectId: 'p', capturedAt: new Date().toISOString() };
  const photo = (await saveMaterialFile({ ...base, kind: 'photo', filename: 'a.jpg', bytes: new Uint8Array([42]), clientId: 'a' })).material;
  const note = saveMaterialText({ ...base, kind: 'note', text: '周末', clientId: 'b' }).material;
  const dir = join(home(), 'agent'); mkdirSync(dir);
  await stageMaterials(dir, 'p', [note.id, photo.id]);
  const items = JSON.parse(readFileSync(join(dir, 'materials/index.json'), 'utf8'));
  expect(items.map((x: { id: string }) => x.id)).toEqual([note.id, photo.id]);
  expect(readFileSync(join(dir, items[0].file), 'utf8')).toBe('周末');
  expect(readFileSync(join(dir, items[1].file))[0]).toBe(42);
  await expect(stageMaterials(dir, 'x', [photo.id])).rejects.toThrow();
});
