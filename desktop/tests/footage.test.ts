import { beforeEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { database } from '../server/db';
import { saveMaterialFile } from '../server/materials';
import { fingerprint } from '../server/media/footage';
import { home } from '../server/paths';
import { stageMaterials } from '../server/production/agentFilm';
import { freshHome } from './helpers';

beforeEach(freshHome);

test('cached Vision data accompanies the selected file only while its fingerprint matches', async () => {
  const { material } = await saveMaterialFile({ filename: '商品.jpg', kind: 'photo', bytes: new Uint8Array([12]),
    projectId: 'p', capturedAt: '', clientId: 'photo' });
  const dir = join(home(), 'work');
  mkdirSync(dir);
  const scan = { frames: [{ time: 0, text: '文具', labels: ['notebook'] }] };
  for (const key of [fingerprint(material), 'old']) {
    database().query('INSERT OR REPLACE INTO material_scans(material_id,fingerprint,data) VALUES (?,?,?)')
      .run(material.id, key, JSON.stringify(scan));
    await stageMaterials(dir, 'p', [material.id]);
    const [item] = JSON.parse(readFileSync(join(dir, 'materials/index.json'), 'utf8'));
    expect(item.vision).toEqual(key === 'old' ? undefined : scan);
  }
});
