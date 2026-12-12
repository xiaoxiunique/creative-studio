/// 来源：薯薯桌面版 src/main/platforms/kuaishou/{client,sig3}.ts。
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { draftFor, checkPackage } from '../../../server/publish/targets';
import { cookieValue, platformCookieHeader } from '../ports';
import { PlatformError, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 快手创作者中心纯协议（Cookie 来自账号分区）：读资料走 home/userInfo，发视频走
/// pre → 二进制上传 → finish（带 __NS_sig3）→ submit（实测免签）。签名 VM 在 resources/kuaishou。
/// 来源：薯薯桌面版 apps/shushu-desktop/src/main/platforms/kuaishou。

const BASE = 'https://cp.kuaishou.com';
const SID = 'kuaishou.web.cp.api';
const PH_KEY = `${SID}_ph`;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let resourcesDir = '';
export function setKuaishouResources(dir: string) { resourcesDir = dir; }

export function sig3(rawBody: string): Promise<string> {
  const script = join(resourcesDir, 'kuaishou', 'sig3-cli.cjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), 10_000);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', error => { clearTimeout(timer); reject(PlatformError.failed(`快手签名器启动失败：${error.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(PlatformError.failed(`快手签名器失败：${stderr.trim() || `退出码 ${code}`}`));
      try {
        const result = JSON.parse(stdout) as { ok?: boolean; sig?: string; err?: string };
        if (!result.ok || !result.sig) return reject(PlatformError.failed(`快手签名器返回：${result.err ?? stdout.slice(0, 200)}`));
        resolve(result.sig);
      } catch {
        reject(PlatformError.failed(`快手签名器输出异常：${stdout.slice(0, 200)}`));
      }
    });
    child.stdin.end(rawBody);
  });
}

function headers(cookie: string, referer: string): Record<string, string> {
  return {
    'User-Agent': UA, Accept: 'application/json', Origin: BASE, Referer: referer,
    'Content-Type': 'application/json;charset=UTF-8', Cookie: cookie,
  };
}

async function cpPost(cookie: string, path: string, body: Record<string, unknown> = {},
  sign = true, referer = `${BASE}/article/comment`): Promise<Record<string, any>> {
  const ph = cookieValue(cookie, PH_KEY);
  if (!ph) throw PlatformError.loginRequired();
  const raw = JSON.stringify({ ...body, [PH_KEY]: ph });
  const url = BASE + path + (sign ? `${path.includes('?') ? '&' : '?'}__NS_sig3=${await sig3(raw)}` : '');
  const response = await fetch(url, { method: 'POST', body: raw, headers: headers(cookie, referer), signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  let data: Record<string, any>;
  try { data = await response.json(); } catch { throw PlatformError.failed(`快手接口返回非 JSON（HTTP ${response.status}）`); }
  const result = Number(data.result);
  if (result === 109) throw PlatformError.loginRequired();
  if (result === 500002) throw PlatformError.failed(`快手签名校验失败：${data.message ?? 'SIGN_ERROR'}`);
  if (result !== 1) throw PlatformError.failed(`快手接口失败：${data.message ?? data.error_msg ?? `result=${data.result ?? '无'}`}`);
  return data;
}

function profileFromHome(data: Record<string, any>, uid: string): Profile {
  const user = data.coreUserInfo ?? data.user ?? data.userInfo ?? data;
  return {
    uid,
    nickname: String(user.userName ?? user.nickname ?? user.name ?? `快手用户 ${uid}`),
    avatarUrl: typeof (user.headUrl ?? user.avatar ?? user.avatarUrl) === 'string' ? (user.headUrl ?? user.avatar ?? user.avatarUrl) : null,
    handle: user.userName ? String(user.userName) : uid,
  };
}

export async function identifyKuaishou(partition: string): Promise<Profile | null> {
  const cookie = await platformCookieHeader(partition, 'kuaishou');
  const uid = cookieValue(cookie, 'userId') ?? cookieValue(cookie, 'bUserId');
  if (!uid || !cookieValue(cookie, SID + '_st')) return null;
  let home: Record<string, any> = {};
  try {
    home = (await cpPost(cookie, '/rest/cp/creator/pc/home/userInfo', {}, true, `${BASE}/profile`)).data ?? {};
  } catch { /* 作品列表能拉通也算登录 */ }
  return profileFromHome(home, uid);
}

export async function checkKuaishou(account: AccountRef) {
  const profile = await identifyKuaishou(account.partition).catch(e => {
    if (e instanceof PlatformError && e.kind === 'loginRequired') return null;
    throw e;
  });
  if (!profile) return { status: 'expired' as const, detail: '快手创作者中心没有认出登录用户' };
  return { status: 'ok' as const, detail: '快手接口可访问', profile };
}

const uploadUrls = (endpoint: string, token: string) => {
  const base = `${endpoint.startsWith('http') ? endpoint : `https://${endpoint}`}/api/upload`;
  const t = `upload_token=${encodeURIComponent(token)}`;
  return {
    whole: `${base}?${t}`,
    fragment: (id: number) => `${base}/fragment?${t}&fragment_id=${id}`,
    complete: (count: number) => `${base}/complete?${t}&fragment_count=${count}`,
  };
};

async function uploadBinary(endpoint: string, token: string, file: string) {
  const data = readFileSync(file);
  const urls = uploadUrls(endpoint, token);
  if (data.length <= 8 * 1024 * 1024) {
    const response = await fetch(urls.whole, {
      method: 'POST', body: data, headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!response.ok) throw PlatformError.failed(`快手视频上传失败（HTTP ${response.status}）`);
    return;
  }
  const chunkSize = 4 * 1024 * 1024;
  let fragment = 0;
  for (let offset = 0; offset < data.length; offset += chunkSize, fragment++) {
    const chunk = data.subarray(offset, Math.min(offset + chunkSize, data.length));
    const response = await fetch(urls.fragment(fragment), {
      method: 'POST', body: chunk,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${offset}-${offset + chunk.length - 1}/${data.length}` },
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!response.ok) throw PlatformError.failed(`快手视频分片 ${fragment} 上传失败（HTTP ${response.status}）`);
  }
  const response = await fetch(urls.complete(fragment), { method: 'POST', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw PlatformError.failed(`快手视频上传收尾失败（HTTP ${response.status}）`);
}

export async function publishKuaishou(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('kuaishou', pkg);
  const invalid = checkPackage('kuaishou', draft);
  if (invalid) throw PlatformError.failed(invalid);
  const size = statSync(pkg.video, { throwIfNoEntry: false })?.size ?? 0;
  if (!size) throw PlatformError.failed('视频文件是空的');
  const cookie = await platformCookieHeader(account.partition, 'kuaishou');
  const publishPage = `${BASE}/article/publish/video`;
  const pre = (await cpPost(cookie, '/rest/cp/works/v2/video/pc/upload/pre', { uploadType: 1 }, true, publishPage)).data ?? {};
  const token = pre.token ?? pre.uploadToken;
  const endpoints = Array.isArray(pre.endPoints) ? pre.endPoints.map(String) : [];
  const fileId = pre.fileId;
  if (!token || !endpoints.length) throw PlatformError.failed('快手预上传没有返回 token / endPoints');
  await uploadBinary(endpoints[0], token, pkg.video);
  const fileType = extname(pkg.video).toLowerCase() === '.mov' ? 'video/quicktime' : 'video/mp4';
  const finished = (await cpPost(cookie, '/rest/cp/works/v2/video/pc/upload/finish', {
    token, fileName: basename(pkg.video), fileType, fileLength: size,
  }, true, publishPage)).data ?? {};
  if (!fileId && !finished.fileId) throw PlatformError.failed('快手 finish 没有返回 fileId');
  const submitted = await cpPost(cookie, '/rest/cp/works/v2/video/pc/submit', {
    fileId: finished.fileId ?? fileId, coverKey: finished.coverKey, mediaId: finished.mediaId,
    coverTimeStamp: 0, caption: draft.body, photoStatus: 1, coverType: 1, coverTitle: '', photoType: 0,
    collectionId: '', publishTime: 0, longitude: '', latitude: '', notifyResult: 0,
    domain: '', secondDomain: '', downloadType: 1, disableNearbyShow: false, allowSameFrame: true,
    movieId: '', activityIds: [], coverCropped: false, pkCoverKey: '', openPrePreview: false,
    riseQuality: false, chapters: [],
  }, false, publishPage);
  const data = submitted.data ?? {};
  const id = data.workId ?? data.photoId ?? data.id;
  return { id: id ? String(id) : null, url: id ? `https://www.kuaishou.com/short-video/${id}` : null };
}
