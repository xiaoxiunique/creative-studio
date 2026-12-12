import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

test('调试端口不接受外部来源', () => {
  expect(read('electron/main.cjs')).not.toContain('remote-allow-origins');
});

test('账号服务令牌不走 URL 查询且不开放 CORS', () => {
  const host = read('electron/accounts/host.ts');
  expect(host).not.toContain('Access-Control-Allow-Origin');
  expect(host).not.toContain("searchParams.get('token')");
  expect(read('electron/accounts/login.ts')).not.toContain('toolbarOrigin');
});

test('登录栏通过 IPC 调用账号服务', () => {
  expect(existsSync(join(root, 'electron/accounts/login-preload.cjs'))).toBe(true);
  const host = read('electron/accounts/host.ts');
  expect(host).toContain('accounts:login-state');
  expect(host).toContain('accounts:login-paste');
  expect(host).toContain('accounts:login-wechat');
});

test('主窗口的 https 新窗口链接交给系统浏览器', () => {
  const main = read('electron/main.cjs');
  expect(main).toContain('shell.openExternal');
  expect(main).toContain('setWindowOpenHandler');
});
