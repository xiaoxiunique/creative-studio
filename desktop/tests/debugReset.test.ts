import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { database } from '../server/db';
import { startServer } from '../server/http/app';
import { saveMaterialText } from '../server/materials';
import { home, workDir } from '../server/paths';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { freshHome } from './helpers';

let server: ReturnType<typeof startServer>;
beforeEach(() => { freshHome(); server = startServer({ port: 0 }); });
afterEach(() => server.stop());

test('调试清空：删掉项目、素材和作品目录，保留账号和配对口令，并留一份备份', async () => {
  const projectId = createProject({ name: '海边', type: 'general' }).id;
  saveMaterialText({ projectId, text: '潮水', kind: 'note', capturedAt: '', clientId: '1' });
  writeFileSync(join(workDir('wrk_1'), 'video.mp4'), 'x');
  database().run('INSERT INTO accounts(data) VALUES (?)', [JSON.stringify({ id: 'acc_1', platform: 'douyin' })]);

  const res = await fetch(server.url + '/api/debug/reset', { method: 'POST', headers: { Authorization: 'Bearer ' + server.token } });
  expect(res.status).toBe(200);

  expect(stores.projects.all()).toEqual([]);
  expect(stores.materials.all()).toEqual([]);
  expect(existsSync(join(home(), 'works', 'wrk_1'))).toBe(false);
  expect(database().query('SELECT id FROM accounts').all()).toEqual([{ id: 'acc_1' }]);
  expect(existsSync(join(home(), 'token'))).toBe(true);

  const [backup] = readdirSync(join(home(), 'backups')).filter(n => n.startsWith('reset-'));
  expect(existsSync(join(home(), 'backups', backup, 'shizhen.sqlite'))).toBe(true);
  expect(existsSync(join(home(), 'backups', backup, 'works', 'wrk_1', 'video.mp4'))).toBe(true);

  // 清空后照常能用。
  expect(createProject({ name: '重来', type: 'general' }).name).toBe('重来');
});
