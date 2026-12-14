import type { XianyuItem } from "@shared/types";
import { store } from "../../accounts/store";
import { kvDelete, kvGet, kvSet } from "../../db";
import { delist, fetchPosts } from "./client";

/// 设置页「商品资料」只列在售；商品管理页要看到全部状态。
/// 两个缓存分开，避免资料页把已卖出 / 已下架也读进来；都缓存 6 小时，点刷新才重新读。

const CACHE_MS = 6 * 3600_000;
const SNAPSHOT_LIMIT = 200;

const snapshotKey = (accountId: string) => `xianyu_off_shelf_v1:${accountId}`;

function readSnapshots(accountId: string): Record<string, XianyuItem> {
  return kvGet<Record<string, XianyuItem>>(snapshotKey(accountId)) ?? {};
}

/** 下架成功后记一份本地快照：闲鱼列表接口不返回已下架商品，靠它让「已下架」还能查到。 */
export function rememberXianyuOffShelfItem(accountId: string, item: XianyuItem): void {
  const snapshots = readSnapshots(accountId);
  snapshots[item.id] = { ...item, status: "offShelf" };
  const ids = Object.keys(snapshots);
  for (const id of ids.slice(0, Math.max(0, ids.length - SNAPSHOT_LIMIT))) delete snapshots[id];
  kvSet(snapshotKey(accountId), snapshots);
}

/** 旧缓存里曾在售、现在接口不返回的商品，按已下架补一份快照（只补一次，之后走正常快照）。 */
function backfillSnapshots(accountId: string, apiItems: XianyuItem[]): void {
  const snapshots = readSnapshots(accountId);
  const seen = new Set(apiItems.map((item) => item.id));
  let changed = false;
  for (const key of [`xianyu_items:${accountId}`, `xianyu_items_v2:${accountId}`]) {
    const cached = kvGet<{ items: XianyuItem[] }>(key);
    for (const item of cached?.items ?? []) {
      if (item.status !== "onSale" || seen.has(item.id) || snapshots[item.id]) continue;
      snapshots[item.id] = { ...item, status: "offShelf" };
      seen.add(item.id);
      changed = true;
    }
  }
  if (!changed) return;
  const ids = Object.keys(snapshots);
  for (const id of ids.slice(0, Math.max(0, ids.length - SNAPSHOT_LIMIT))) delete snapshots[id];
  kvSet(snapshotKey(accountId), snapshots);
}

/** 把本地快照并进管理列表；接口重新返回这个商品（重新上架 / 卖出）时丢掉快照。 */
function mergeSnapshots(accountId: string, items: XianyuItem[]): XianyuItem[] {
  const snapshots = readSnapshots(accountId);
  const byId = new Map(items.map((item) => [item.id, item]));
  let changed = false;
  for (const [id, snapshot] of Object.entries(snapshots)) {
    const current = byId.get(id);
    if (current) {
      // 重新上架后接口会重新返回 onSale；快照留着不展示，等卖出/再次下架时再处理。
      if (current.status === "sold") {
        delete snapshots[id];
        changed = true;
      }
      continue;
    }
    items.push({ ...snapshot, status: "offShelf" });
  }
  if (changed) kvSet(snapshotKey(accountId), snapshots);
  return items;
}

const statusOf = (visibility: string): XianyuItem["status"] =>
  visibility === "public" ? "onSale" : visibility === "sold" ? "sold" : "offShelf";

async function loadItems(accountId: string, refresh: boolean, all: boolean): Promise<XianyuItem[]> {
  const cacheKey = all ? `xianyu_items_all_v1:${accountId}` : `xianyu_items_v2:${accountId}`;
  const cached = kvGet<{ at: number; items: XianyuItem[] }>(cacheKey);
  if (!refresh && cached && Date.now() - cached.at < CACHE_MS) {
    if (!all) return cached.items;
    backfillSnapshots(accountId, cached.items);
    return mergeSnapshots(accountId, cached.items);
  }
  const account = store.account(accountId);
  if (!account || account.platform !== "xianyu") throw new Error("没有这个闲鱼账号");
  const items: XianyuItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    const result = await fetchPosts(account, cursor);
    for (const post of result.posts) {
      if (!all && post.visibility !== "public") continue;
      items.push({
        id: post.id,
        title: post.title ?? "",
        coverUrl: post.coverUrl,
        price: post.extra?.price ?? null,
        status: statusOf(post.visibility ?? ""),
      });
    }
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  kvSet(cacheKey, { at: Date.now(), items });
  if (!all) return items;
  backfillSnapshots(accountId, items);
  return mergeSnapshots(accountId, items);
}

/** 商品资料用：只列在售 */
export const listXianyuItems = (accountId: string, refresh = false) => loadItems(accountId, refresh, false);

/** 商品管理页用：在售 / 已卖出 / 已下架都列 */
export const listXianyuManageItems = (accountId: string, refresh = false) => loadItems(accountId, refresh, true);

/** 下架并记住快照，供商品管理页「已下架」继续查到 */
export async function delistXianyuItem(accountId: string, account: Parameters<typeof delist>[0], item: XianyuItem): Promise<void> {
  await delist(account, item.id);
  rememberXianyuOffShelfItem(accountId, item);
  // 下架后在售缓存还是旧的，清掉让资料页 / 商品管理页重新拉。
  invalidateXianyuItems(accountId);
}

/** 商品变了（下架、新发布）：清掉商品列表缓存 */
export function invalidateXianyuItems(accountId: string): void {
  kvDelete(`xianyu_items:${accountId}`);
  kvDelete(`xianyu_items_v2:${accountId}`);
  kvDelete(`xianyu_items_all_v1:${accountId}`);
}
