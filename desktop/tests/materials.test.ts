import { beforeEach, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { listMaterials, materialUsages, saveMaterialFile, saveMaterialText } from '../server/materials';
import { materialDir } from '../server/paths';
import { stores } from '../server/store';
import type { Work } from '../server/types';
import { attachmentName } from '../ui/src/meta';
import { freshHome } from './helpers';

beforeEach(freshHome);
const bytes = new TextEncoder().encode('png');

test('same clientId returns existing', async () => {
  const input = { bytes, filename: 'A.PNG', kind: 'screenshot' as const, projectId: null, capturedAt: '2026-12-12T01:00:00Z', clientId: 'c1' };
  const first = await saveMaterialFile(input);
  const second = await saveMaterialFile(input);
  expect(first.created).toBe(true);
  expect(second.created).toBe(false);
  expect(second.material.id).toBe(first.material.id);
  expect(listMaterials().length).toBe(1);
  expect(readdirSync(materialDir()).length).toBe(1);
  expect(first.material.file!.endsWith('.png')).toBe(true);
});

test('text material idempotent', () => {
  const a = saveMaterialText({ kind: 'note', text: '想法', projectId: 'prj_a', capturedAt: '2026-12-12T01:00:00Z', clientId: 't1' });
  const b = saveMaterialText({ kind: 'note', text: '想法', projectId: 'prj_a', capturedAt: '2026-12-12T01:00:00Z', clientId: 't1' });
  expect(b.created).toBe(false);
  expect(b.material.id).toBe(a.material.id);
});

test('list filters by project and sorts', async () => {
  const mk = (clientId: string, projectId: string, capturedAt: string) =>
    saveMaterialText({ kind: 'note', text: clientId, projectId, capturedAt, clientId });
  mk('1', 'prj_a', '2026-12-10T00:00:00Z'); mk('2', 'prj_b', '2026-12-11T00:00:00Z'); mk('3', 'prj_a', '2026-12-12T00:00:00Z');
  expect(listMaterials('prj_a').map((m) => m.text)).toEqual(['3', '1']);
});

test('usages from versions', () => {
  const by = { agent: 'claude' as const };
  const work: Work = {
    id: 'wrk_1', projectId: 'prj_a', topicId: null, title: 't', script: '', takeFile: null, transcript: null,
    currentVersion: 1, comments: [], createdAt: '', versions: [{
      n: 1, parent: null, createdAt: '', video: null, by, note: '', changedSegmentIds: [],
      edit: { segments: [
        { id: 's1', src: { start: 0, end: 3 }, caption: '', overlays: [], by },
        { id: 's2', src: { start: 5, end: 9 }, caption: '', overlays: [{ materialId: 'mat_x', from: 1, to: 2, layout: 'pip' }], by },
      ] },
    }],
  };
  stores.works.put(work);
  stores.works.appendVersion(work.id, { ...work.versions[0], edit: { segments: [] }, n: 2, parent: 1,
    motion: { source: '', draft: true, voice: 'mac', direction: '', images: ['mat_ref'], visuals: [], report: [], passed: true } });
  expect(materialUsages('mat_ref')).toEqual([{ workId: 'wrk_1', versionN: 2, reference: true }]);
  expect(materialUsages('mat_x')).toEqual([{ workId: 'wrk_1', versionN: 1, segmentId: 's2', atSec: 4 }]);
});

test('作品附件按媒体类型和时长命名，不显示设备文件名', () => {
  const file = { filename: crypto.randomUUID() + '.mov', kind: 'video' as const, duration: 42.3 };
  expect(attachmentName(file)).toBe('视频 · 0:42');
  expect(attachmentName({ ...file, kind: 'photo' })).toBe('照片');
  expect(attachmentName({ ...file, kind: 'voice', duration: 8 })).toBe('语音 · 0:08');
});
