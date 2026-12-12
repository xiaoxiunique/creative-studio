import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverPath } from '../assets';
import { emit } from '../events';
import { HttpError } from '../http/router';
import { creativeSpace } from '../freeplay';
import { workDir } from '../paths';
import { stores } from '../store';
import type { Account, Publication, PublishPlatform, PublishVisibility, Work } from '../types';
import { generatePublish } from '../writing';
import { bridge, BridgeError, BridgeUnavailable, bridgeStatus, type PublishBridge } from './bridge';
import { draftFor, PRIVATE_PLATFORMS } from './targets';
import {
  getAccount, listPublications, publicationsForWork, savePublication, setPublicationStatus, updateAccountStatus,
} from './store';

const STALE_MS = 10 * 60_000;

export interface CurrentPackage {
  title: string; body: string; tags: string[];
  destination: PublishPlatform | 'export'; versionN: number;
  cover: string; video: string;
}

/** The package file only counts for the current version and the project's current destination. */
export function currentPackage(w: Work): CurrentPackage | undefined {
  const n = w.currentVersion;
  if (!n || w.preparedVersion !== n) return;
  const v = w.versions.find(item => item.n === n);
  if (!v?.video || !existsSync(v.video) || !existsSync(coverPath(w.id, n))) return;
  try {
    const p = JSON.parse(readFileSync(join(workDir(w.id), 'publish.json'), 'utf8'));
    // Legacy copy was always written for Xiaohongshu.
    const destination = p.destination ?? 'xiaohongshu';
    if (p.versionN !== n || destination !== creativeSpace(w.projectId)?.settings.destination) return;
    return {
      title: String(p.title ?? ''), body: String(p.body ?? ''), tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      destination, versionN: n, cover: coverPath(w.id, n), video: v.video,
    };
  } catch {
    return; // Missing or interrupted packages can be prepared again.
  }
}

function work(id: string): Work {
  const w = stores.works.get(id);
  if (!w) throw new HttpError(404, `未找到作品 ${id}`);
  return w;
}

export interface PublishSelection {
  publications: Publication[];
  skipped: Array<{ accountId: string; reason: string }>;
}

export interface PublishOptions {
  /** The user checked the platform after an interrupted attempt. */
  retryUncertain?: boolean;
  /** Douyin uses this; other adapters keep their own default (public). */
  visibility?: PublishVisibility;
}

const active = new Set<string>();
const activeKey = (workId: string, versionN: number, accountId: string) => `${workId}:${versionN}:${accountId}`;

function latestFor(workId: string, versionN: number, accountId: string): Publication | undefined {
  return listPublications(workId).filter(p => p.versionN === versionN && p.accountId === accountId).at(-1);
}

function start(publication: Publication, account: Account, pkg: {
  workTitle: string; versionN: number; title: string; body: string; tags: string[]; video: string; cover?: string | null;
  visibility?: PublishVisibility;
}) {
  const key = activeKey(publication.workId, publication.versionN, publication.accountId);
  active.add(key);
  const heartbeat = setInterval(() => {
    try { setPublicationStatus(publication.id, { status: 'publishing' }); } catch { /* already finished */ }
  }, 60_000);
  const task = (async () => {
    setPublicationStatus(publication.id, { status: 'publishing' });
    try {
      const result = await bridge().publish(account, pkg);
      setPublicationStatus(publication.id, { status: 'success', url: result.url ?? null });
    } catch (e) {
      if (e instanceof BridgeUnavailable) {
        // 本机服务在发布中途断了：上传可能已经完成，不能当成没发过。
        setPublicationStatus(publication.id, { status: 'uncertain', error: '桌面客户端中断，发布结果不确定，请先到平台核对' });
      } else if (e instanceof BridgeError && e.kind === 'timeout') {
        // The upload may have finished after the local timeout. Never re-upload blindly.
        setPublicationStatus(publication.id, { status: 'uncertain', error: '发布没有及时返回，可能已经发出，请先到平台核对' });
      } else {
        const message = (e as Error).message || '发布失败';
        if (e instanceof BridgeError && e.kind === 'loginRequired')
          updateAccountStatus(account.id, 'expired', '发布时发现登录已失效，请重新登录');
        setPublicationStatus(publication.id, { status: 'failed', error: message });
      }
    }
  })();
  running.add(task);
  void task.finally(() => {
    clearInterval(heartbeat);
    active.delete(key);
    running.delete(task);
  });
}

const running = new Set<Promise<void>>();

/** Tests await the background uploads; the HTTP route returns immediately. */
export async function waitForPublishes() {
  while (running.size) await Promise.all([...running]);
}

export function requestPublish(workId: string, versionN: number, accountIds: string[], options: PublishOptions = {}): PublishSelection {
  const w = work(workId);
  if (w.currentVersion !== versionN) throw new HttpError(409, '请刷新后选择当前成片');
  const version = w.versions.find(v => v.n === versionN);
  if (!version?.video || !existsSync(version.video)) throw new HttpError(409, '请刷新后选择当前成片');
  if (version.motion?.draft) throw new HttpError(409, '草稿视频不能发布，请先确认定稿');
  const pkg = currentPackage(w);
  if (!pkg) throw new HttpError(409, '请为当前版本和平台重新准备发布包');
  const requested = options.visibility ?? 'public';
  const chosen = [...new Set(accountIds)].map(id => getAccount(id));
  if (requested === 'private' && chosen.some(a => a && !PRIVATE_PLATFORMS.includes(a.platform)))
    throw new HttpError(400, '「仅自己可见」目前只支持抖音，请取消其他平台或改为公开');
  const records: Publication[] = [];
  const skipped: PublishSelection['skipped'] = [];
  for (const id of [...new Set(accountIds)]) {
    const account = getAccount(id);
    if (!account) throw new HttpError(404, `未找到账号 ${id}`);
    if (!['ok', 'unchecked'].includes(account.status)) {
      skipped.push({ accountId: id, reason: `${account.nickname} 的登录${account.status === 'expired' ? '已失效' : '状态异常'}，请先重新登录` });
      continue;
    }
    if (active.has(activeKey(workId, versionN, id))) {
      skipped.push({ accountId: id, reason: `${account.nickname} 正在发布这一版` });
      continue;
    }
    const previous = latestFor(workId, versionN, id);
    if (previous?.status === 'success') {
      skipped.push({ accountId: id, reason: `${account.nickname} 已经发过这一版` });
      continue;
    }
    if (previous?.status === 'publishing' || previous?.status === 'queued') {
      if (Date.now() - Date.parse(previous.updatedAt) < STALE_MS) {
        skipped.push({ accountId: id, reason: `${account.nickname} 正在发布这一版` });
        continue;
      }
    }
    if (previous?.status === 'uncertain' || previous?.status === 'publishing') {
      if (!options.retryUncertain) {
        skipped.push({ accountId: id, reason: `${account.nickname} 上次发布结果不确定，请先到平台核对再重试` });
        continue;
      }
      setPublicationStatus(previous.id, { status: 'failed', error: '已核对，确认重新发布' });
    }
    const draft = draftFor(account.platform, pkg);
    const visibility = requested === 'private' && PRIVATE_PLATFORMS.includes(account.platform) ? 'private' : 'public';
    const record = savePublication({
      workId, versionN, accountId: id, platform: account.platform, title: draft.title || draft.body.slice(0, 20), visibility,
    });
    records.push(record);
    start(record, account, {
      workTitle: w.title, versionN, title: draft.title, body: draft.body, tags: draft.tags,
      video: pkg.video, cover: pkg.cover, visibility,
    });
  }
  if (!records.length) {
    const reason = skipped.map(s => s.reason).join('；') || '没有可发布的账号';
    throw new HttpError(409, reason);
  }
  emit({ type: 'work', id: workId });
  return { publications: records, skipped };
}

/** Formal versions only. Drafts and projects without selected accounts never publish. */
export async function autoPublishVersion(workId: string, versionN: number): Promise<Publication[]> {
  const w = stores.works.get(workId);
  if (!w) return [];
  const p = creativeSpace(w.projectId);
  const accountIds = (p?.settings.autoPublishAccounts ?? []).filter(id => !!getAccount(id));
  if (!p || !accountIds.length) return [];
  const version = w.versions.find(v => v.n === versionN);
  if (!version || version.motion?.draft) return [];
  if (w.currentVersion !== versionN) return [];
  if (!(await bridgeStatus()).available) {
    console.error('自动发布跳过：发布需要打开桌面客户端');
    return [];
  }
  if (!currentPackage(w)) {
    try { await generatePublish(workId); } catch (e) { console.error('自动发布：准备发布包失败', e); return []; }
  }
  try {
    const { publications } = requestPublish(workId, versionN, accountIds);
    return publications;
  } catch (e) {
    // Already published, still uploading, or waiting for the user to check the platform:
    // none of these should turn a successful render into a failed one.
    console.error('自动发布跳过：', (e as Error).message);
    return [];
  }
}

export function publicationsOf(workId: string): Publication[] {
  return publicationsForWork(workId);
}

export { bridgeStatus };
export type { PublishBridge };
