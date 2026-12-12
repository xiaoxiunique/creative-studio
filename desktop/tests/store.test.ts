import { beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection, resetStoresForTest } from '../server/store';
import { newId } from '../server/ids';
import { dataFile } from '../server/paths';

beforeEach(() => {
  process.env.SHIZHEN_HOME = mkdtempSync(join(tmpdir(), 'shizhen-'));
  resetStoresForTest();
});

test('put then get returns same item', () => {
  const c = new Collection<{ id: string; v: number }>('things');
  c.put({ id: 'a', v: 1 });
  expect(c.get('a')).toEqual({ id: 'a', v: 1 });
});

test('persists across reload', () => {
  new Collection<{ id: string; v: number }>('things').put({ id: 'a', v: 1 });
  resetStoresForTest();
  expect(new Collection<{ id: string; v: number }>('things').get('a')).toEqual({ id: 'a', v: 1 });
});

test('update missing throws', () => {
  const c = new Collection<{ id: string }>('things');
  expect(() => c.update('nope', (x) => x)).toThrow('未找到');
});

test('atomic write leaves valid json', () => {
  const c = new Collection<{ id: string; v: number }>('things');
  for (let i = 0; i < 200; i++) c.put({ id: `i${i}`, v: i });
  const parsed = JSON.parse(readFileSync(dataFile('things.json'), 'utf8'));
  expect(parsed.length).toBe(200);
  expect(readdirSync(process.env.SHIZHEN_HOME!).some((f) => f.endsWith('.tmp'))).toBe(false);
});

test('newId format', () => {
  expect(newId('mat')).toMatch(/^mat_[0-9a-z]{12}$/);
});
