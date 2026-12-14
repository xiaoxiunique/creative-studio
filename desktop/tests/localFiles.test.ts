import { beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitLog, listDir, readFile, searchText } from '../server/localFiles';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lf-'));
  mkdirSync(join(root, 'app/src'), { recursive: true });
  mkdirSync(join(root, 'node_modules/x'), { recursive: true });
  writeFileSync(join(root, 'README.md'), '# 拾帧\n手机记灵感，Mac 出片。\n');
  writeFileSync(join(root, 'app/src/main.ts'), 'export const name = "shizhen";\n');
  writeFileSync(join(root, 'node_modules/x/index.js'), 'noise');
});

test('listDir walks a tree but skips dependency folders', () => {
  const out = listDir(root, 3);
  expect(out).toContain('README.md');
  expect(out).toContain('app/src/main.ts');
  expect(out).not.toContain('index.js');
});

test('readFile reads text in pages and says what is left', () => {
  writeFileSync(join(root, 'long.txt'), 'a'.repeat(25000));
  const first = readFile(join(root, 'long.txt'));
  expect(first.text.length).toBe(20000);
  expect(first.remaining).toBe(5000);
  expect(readFile(join(root, 'long.txt'), 20000).remaining).toBe(0);
  expect(readFile(join(root, 'README.md')).text).toContain('手机记灵感');
});

test('searchText finds lines with file and line number', async () => {
  const hits = await searchText('Mac 出片', root);
  expect(hits).toContain('README.md:2');
});

test('gitLog explains when the folder is not a repository', async () => {
  expect(await gitLog(root)).toContain('不是 git 仓库');
});
