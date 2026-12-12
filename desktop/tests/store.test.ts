import { beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resetStoresForTest, stores, transaction } from '../server/store';
import { newId } from '../server/ids';
import { dataFile } from '../server/paths';
import { database } from '../server/db';
import { freshHome } from './helpers';

beforeEach(freshHome);
const note = (id: string) => ({ id, projectId: 'p', kind: 'note' as const, text: '素材', createdAt: '', capturedAt: '' });

test('per-row upsert preserves order and reads a fresh value, even after restart', () => {
  const c = stores.materials;
  c.put(note('a'));
  c.put(note('b'));
  c.update('a', m => ({ ...m, text: '修改' }));
  c.get('a')!.text = '未保存';
  expect(c.get('a')?.text).toBe('修改');
  resetStoresForTest();
  expect(stores.materials.all()).toEqual([{ ...note('a'), text: '修改' }, note('b')]);
  expect(existsSync(dataFile('shizhen.sqlite'))).toBe(true);
  expect(existsSync(dataFile('materials.json'))).toBe(false);
  expect(() => c.update('nope', x => x)).toThrow('未找到');
});

test('legacy data imports once without rewriting the source or resurrecting deleted rows', () => {
  const original = JSON.stringify([note('a'), note('b')]);
  writeFileSync(dataFile('materials.json'), original);
  expect(stores.materials.all()).toEqual([note('a'), note('b')]);
  stores.materials.remove('a');
  resetStoresForTest();
  expect(stores.materials.all()).toEqual([note('b')]);
  expect(readFileSync(dataFile('materials.json'), 'utf8')).toBe(original);
});

test('bad legacy data rolls back the whole import and can be corrected before retrying', () => {
  writeFileSync(dataFile('materials.json'), JSON.stringify([note('before')]));
  for (const invalid of ['[', '{}', '[{}]', '[{"id":"a"},{"id":"a"}]']) {
    writeFileSync(dataFile('jobs.json'), invalid);
    expect(() => stores.materials.all()).toThrow('jobs.json');
  }
  writeFileSync(dataFile('materials.json'), JSON.stringify([note('after')]));
  writeFileSync(dataFile('jobs.json'), '[]');
  expect(stores.materials.all()).toEqual([note('after')]);
});

test('a unique upload conflict rolls back the transaction, including related records', () => {
  stores.materials.put({ ...note('a'), clientId: 'ios1' });
  expect(() => transaction(() => {
    stores.topics.put({ id: 't', projectId: 'p', title: '标题', why: '', status: 'new', materialIds: [], createdAt: '' });
    stores.materials.put({ ...note('b'), clientId: 'ios1' });
  })).toThrow();
  expect(stores.topics.get('t')).toBeUndefined();
  expect(stores.materials.all()).toHaveLength(1);
});

test('latest job uses insertion order even when an older job logs a late update', () => {
  const job = { kind: 'produce' as const, status: 'done' as const, workId: 'w', createdAt: '', log: [] };
  for (let i = 0; i < 200; i++) stores.jobs.put({ ...job, id: 'job_' + i });
  stores.jobs.update('job_0', j => ({ ...j, log: ['late'] }));
  stores.jobs.put({ ...job, id: 'queued', workId: 'w2', status: 'queued' });
  resetStoresForTest();
  expect(stores.jobs.all()).toHaveLength(201);
  expect(stores.jobs.active().map(j => j.id)).toEqual(['queued']);
  expect(stores.jobs.latestByTarget().map(j => j.id)).toEqual(['job_199', 'queued']);
  stores.jobs.put({ ...job, id: 'redo', videoAction: 'motion' });
  expect(stores.jobs.latestForWork('w')?.id).toBe('redo');
  expect(stores.jobs.latestProduce('w')?.id).toBe('job_199');
});

test('newId format', () => {
  expect(newId('mat')).toMatch(/^mat_[0-9a-z]{12}$/);
});

test('migrate creation turns once, keep them out of works.data and cascade with the work', () => {
  const turns = [{ message: '第一句', reply: '好' }, { message: '第二句', reply: '收到' }];
  writeFileSync(dataFile('works.json'), JSON.stringify([{ id: 'w', versions: [], comments: [], creation: { brief: '想法', turns } }]));
  expect(stores.works.get('w')?.creation?.turns).toEqual(turns);
  stores.works.update('w', w => ({ ...w, title: '新标题' }));
  expect(database().query("SELECT json_type(data, '$.creation.turns') AS embedded FROM works").get()).toEqual({ embedded: null });
  resetStoresForTest();
  expect(stores.works.conversation('w').map(({ message, reply }) => ({ message, reply }))).toEqual(turns);
  stores.works.remove('w');
  expect(stores.works.conversation('w')).toEqual([]);
});

test('legacy versions and comments move to separate rows, preserving order and selection', () => {
  const version = { n: 1, parent: null, createdAt: '', video: null, edit: { segments: [] }, by: { agent: 'manual' as const }, note: '', changedSegmentIds: [] };
  const work = { id: 'w', projectId: 'p', topicId: null, title: '标题', script: '脚本', createdAt: '',
    takeFile: null, transcript: null, currentVersion: 1, versions: [version, { ...version, n: 2, parent: 1 }],
    comments: [{ id: 'c', versionN: 2, atSec: 0, text: '保留', createdAt: '' }] };
  writeFileSync(dataFile('works.json'), JSON.stringify([work]));
  expect(stores.works.get('w')).toEqual(work);
  const row = database().query('SELECT data FROM works').get() as { data: string };
  expect(JSON.parse(row.data)).not.toHaveProperty('versions');
  expect(JSON.parse(row.data)).not.toHaveProperty('comments');
  expect(() => stores.works.appendVersion('w', work.versions[1])).toThrow();
  resetStoresForTest();
  expect(stores.works.forProject('p')).toEqual([work]);
  expect(stores.works.version('w', 2)).toEqual(work.versions[1]);
});
