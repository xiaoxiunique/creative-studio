import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CREDENTIAL_PLATFORMS, PLATFORMS, type ImportableAccount, type ImportableResult, type ImportResult, type PlatformId,
} from "@shared/types";
import { ports } from "../../ports";
import { log } from "../log";
import { clearPartition } from "../browser/partition";
import { saveCredential } from "../platforms/credentials";
import { store } from "./store";

/** 薯薯的数据只读打开；导入是「复制分区」，不修改、不删除薯薯的任何文件。 */
export const shushuHome = () =>
  process.env.SHUSHU_HOME || join(homedir(), "Library", "Application Support", "shushu-desktop");

const SUPPORTED = new Set(PLATFORMS.map((p) => p.id));
const SKIP_DIRS = new Set([
  "Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GrShaderCache",
  "GraphiteDawnCache", "ShaderCache", "VideoDecodeStats",
]);

interface Row {
  id: string; platform: string; uid: string; nickname: string; handle: string | null; avatarUrl: string | null;
  partition: string; extra: string | null; updatedAt: number;
  lastResult: string | null; lastDetail: string | null; lastCheckedAt: number | null;
}

export function listImportable(): ImportableResult {
  const file = join(shushuHome(), "shushu.sqlite");
  if (!existsSync(file)) {
    return { available: false, reason: "没有找到薯薯的数据（~/Library/Application Support/shushu-desktop）", accounts: [] };
  }
  let db: DatabaseSync | undefined;
  try {
    // mode=ro：只读打开，不会改动薯薯的库
    db = new DatabaseSync(`file:${encodeURI(file)}?mode=ro`);
    const platforms = [...SUPPORTED];
    const rows = db.prepare(`
      SELECT a.id, a.platform, a.uid, a.nickname, a.handle, a.avatarUrl, a.partition, a.extra, a.updatedAt,
        (SELECT result FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastResult,
        (SELECT detail FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastDetail,
        (SELECT checkedAt FROM session_check c WHERE c.accountId = a.id ORDER BY checkedAt DESC, id DESC LIMIT 1) AS lastCheckedAt
      FROM account a
      WHERE a.platform IN (${platforms.map(() => "?").join(",")})
      ORDER BY a.platform, a.nickname
    `).all(...platforms) as unknown as Row[];
    return {
      available: true,
      accounts: rows.filter((row) => SUPPORTED.has(row.platform as PlatformId)).map((row) => ({
        id: row.id,
        platform: row.platform as PlatformId,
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
  } catch (error) {
    return { available: false, reason: `读取薯薯账号失败：${errorMessage(error)}`, accounts: [] };
  } finally {
    db?.close();
  }
}

function statusOf(result: string | null, updatedAt: number, checkedAt: number | null): ImportableAccount["sourceStatus"] {
  if (!checkedAt && !updatedAt) return "unchecked";
  if (result === "ok" || result === "expired" || result === "verify" || result === "banned" || result === "error") return result;
  return "unchecked";
}

function sameAccount(source: ImportableAccount): boolean {
  return store.accounts().some((account) =>
    account.id === source.id
    || (account.platform === source.platform && account.uid === source.uid)
    || (source.platform === "channels" && account.platform === "channels" && account.nickname === source.nickname));
}

/** 只读复制薯薯的整个账号分区；Cache 之类的可再生目录跳过。 */
async function copyPartition(source: ImportableAccount, destinationName: string): Promise<void> {
  const sourceName = source.partition.replace(/^persist:/, "");
  const root = join(shushuHome(), "Partitions");
  const sourceDir = join(root, sourceName);
  if (!existsSync(sourceDir)) throw new Error("薯薯的分区已经不存在，可能需要重新登录");
  const realRoot = realpathSync(root);
  const realSource = realpathSync(sourceDir);
  if (!realSource.startsWith(realRoot + sep)) throw new Error("分区路径不在薯薯目录里");
  const destination = join(ports().system.userDataPath(), "Partitions", destinationName);
  await mkdir(destination, { recursive: true });
  await cp(realSource, destination, {
    recursive: true, preserveTimestamps: true,
    filter: (path) => {
      const rel = relative(realSource, path);
      return !rel || !SKIP_DIRS.has(rel.split(sep)[0]);
    },
  });
  chmodSync(destination, 0o700);
}

function copyCredential(source: ImportableAccount, accountId: string): void {
  if (!CREDENTIAL_PLATFORMS.includes(source.platform)) return;
  const safeName = source.id.replace(/[^A-Za-z0-9._-]/g, "_") + ".json";
  const file = join(shushuHome(), "credentials", safeName);
  if (!existsSync(file)) return;
  try {
    saveCredential(accountId, JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    log.error("Import", `${source.id} 的协议凭据没复制成：${errorMessage(error)}`);
  }
}

export async function importFromShushu(ids: string[]): Promise<ImportResult> {
  const catalog = listImportable();
  if (!catalog.available) throw new Error(catalog.reason ?? "没有找到薯薯的数据");
  const wanted = new Set(ids.filter((id) => typeof id === "string" && id));
  if (wanted.size === 0) throw new Error("请选择要导入的账号");
  const result: ImportResult = { accounts: [], errors: [] };
  const extras = sourceExtras();
  for (const id of wanted) {
    const source = catalog.accounts.find((account) => account.id === id);
    if (!source) {
      result.errors.push({ id, error: "薯薯里没有这个账号" });
      continue;
    }
    if (sameAccount(source)) {
      result.errors.push({ id, nickname: source.nickname, error: "拍板里已经有这个账号" });
      continue;
    }
    const destinationName = `acct-${randomUUID()}`;
    const partition = `persist:${destinationName}`;
    try {
      if (!/^persist:acct-[A-Za-z0-9-]+$/.test(source.partition)) throw new Error("不是薯薯的账号分区");
      await copyPartition(source, destinationName);
      let extra: Record<string, string> = {};
      try {
        const parsed = JSON.parse(extras.get(source.id) || "{}");
        if (parsed && typeof parsed === "object") extra = parsed as Record<string, string>;
      } catch { /* 旧数据 extra 格式不对就当没有 */ }
      const account = store.importAccount({
        id: source.id, platform: source.platform, uid: source.uid, nickname: source.nickname,
        handle: source.handle, avatarUrl: source.avatarUrl, partition, extra,
      });
      copyCredential(source, account.id);
      try {
        await store.check(account, "manual");
      } catch (error) {
        log.error("Import", `${account.id} 导入后检测没完成：${errorMessage(error)}`);
      }
      result.accounts.push(store.account(account.id) ?? account);
      log.info("Import", `已从薯薯导入 ${account.id}（${source.nickname}）`);
    } catch (error) {
      await clearPartition(partition).catch(() => {});
      result.errors.push({ id, nickname: source.nickname, error: errorMessage(error) });
    }
  }
  return result;
}

function sourceExtras(): Map<string, string> {
  const file = join(shushuHome(), "shushu.sqlite");
  const map = new Map<string, string>();
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(`file:${encodeURI(file)}?mode=ro`);
    const rows = db.prepare("SELECT id, extra FROM account").all() as unknown as Array<{ id: string; extra: string | null }>;
    for (const row of rows) if (row.extra) map.set(row.id, row.extra);
  } catch { /* 没有 extra 就当空 */ } finally {
    db?.close();
  }
  return map;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
