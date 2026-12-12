import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PUBLISH_PLATFORMS, type AccountStatus, type PublishPlatform } from '../types';

/** 薯薯的数据只读打开；导入是「复制分区」，不修改、不删除薯薯的任何文件。 */
export const shushuHome = () =>
  process.env.SHUSHU_HOME || join(homedir(), 'Library', 'Application Support', 'shushu-desktop');

export interface ImportableAccount {
  id: string; platform: PublishPlatform; uid: string; nickname: string;
  handle?: string | null; avatarUrl?: string | null; partition: string;
  sourceStatus: AccountStatus; sourceDetail?: string; sourceCheckedAt?: string;
}

interface Row {
  id: string; platform: string; uid: string; nickname: string; handle: string | null; avatarUrl: string | null;
  partition: string; updatedAt: number; lastResult: string | null; lastDetail: string | null; lastCheckedAt: number | null;
}

export function listImportable(): { available: boolean; reason?: string; accounts: ImportableAccount[] } {
  const file = join(shushuHome(), 'shushu.sqlite');
  if (!existsSync(file)) return { available: false, reason: '没有找到薯薯的数据（~/Library/Application Support/shushu-desktop）', accounts: [] };
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const rows = db.query<Row, string[]>(`
      SELECT a.id, a.platform, a.uid, a.nickname, a.handle, a.avatarUrl, a.partition, a.updatedAt,
        (SELECT result FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastResult,
        (SELECT detail FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastDetail,
        (SELECT checkedAt FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastCheckedAt
      FROM account a
      WHERE a.platform IN (${PUBLISH_PLATFORMS.map(() => '?').join(',')})
      ORDER BY a.platform, a.nickname
    `).all(...PUBLISH_PLATFORMS);
    return {
      available: true,
      accounts: rows.map(row => ({
        id: row.id,
        platform: row.platform as PublishPlatform,
        uid: row.uid,
        nickname: row.nickname,
        handle: row.handle,
        avatarUrl: row.avatarUrl,
        partition: row.partition,
        sourceStatus: statusOf(row.lastResult, row.updatedAt, row.lastCheckedAt),
        sourceDetail: row.lastDetail ?? undefined,
        sourceCheckedAt: row.lastCheckedAt ? new Date(row.lastCheckedAt).toISOString() : undefined,
      })),
    };
  } catch (e) {
    return { available: false, reason: `读取薯薯账号失败：${(e as Error).message}`, accounts: [] };
  } finally {
    db?.close();
  }
}

function statusOf(result: string | null, updatedAt: number, checkedAt: number | null): AccountStatus {
  if (!checkedAt && !updatedAt) return 'unchecked';
  if (result === 'ok' || result === 'expired' || result === 'verify' || result === 'banned' || result === 'error') return result;
  return 'unchecked';
}
