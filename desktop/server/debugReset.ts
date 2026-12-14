import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { database } from './db';
import { emit } from './events';
import { stopJobs } from './production/jobs';
import { home } from './paths';
import { transaction } from './store';

/** 账号登录态和迁移记录留着；配对口令、桥接口令是文件，本来就不动。 */
const KEEP = new Set(['accounts', 'migrations']);

/** 开发调试：清空创作数据好从头测流程。整份先挪进 backups/reset-<时间>/，误点还能找回。 */
export async function resetAllData() {
  await stopJobs();
  const db = database();
  const backup = join(home(), 'backups', 'reset-' + new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(backup, { recursive: true });
  db.run('VACUUM INTO ?', [join(backup, 'shizhen.sqlite')]);
  for (const dir of ['materials', 'works', 'projects']) {
    const from = join(home(), dir);
    if (existsSync(from)) renameSync(from, join(backup, dir));
  }
  const tables = db.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  transaction(() => {
    db.run('PRAGMA defer_foreign_keys = ON');
    for (const { name } of tables) if (!KEEP.has(name)) db.run(`DELETE FROM "${name}"`);
    emit({ type: 'project', id: '' });
  });
  return { backup };
}
