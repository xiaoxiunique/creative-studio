/// 来源：薯薯桌面版 src/main/platforms/bilibili/client.ts。
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { draftFor, checkPackage } from '../../../server/publish/targets';
import { cookieValue, platformCookieHeader } from '../ports';
import { PlatformError, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 哔哩哔哩纯协议：Cookie 来自账号分区（SESSDATA 登录态、bili_jct 当 csrf），不需要浏览器。
/// 认人走 api.bilibili.com/x/web-interface/nav，投稿走网页同一条链：
/// preupload → upos 分片上传 → 封面（可选）→ /x/vu/web/add/v3。

const API = 'https://api.bilibili.com';
const MEMBER = 'https://member.bilibili.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COVER_MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function headers(cookie: string, extra: Record<string, string> = {}): Record<string, string> {
  return { 'User-Agent': UA, Accept: 'application/json', Referer: `${MEMBER}/platform/home`, Origin: MEMBER, Cookie: cookie, ...extra };
}

function unwrap(payload: Record<string, any>, what: string): Record<string, any> {
  const code = Number(payload.code);
  if (code === 0) return payload.data && typeof payload.data === 'object' ? payload.data : {};
  const message = payload.message ?? payload.msg ?? `code=${payload.code ?? '无'}`;
  if (code === -101 || code === -111 || code === -2) throw PlatformError.loginRequired();
  if (code === -352 || code === -412 || code === -351) throw PlatformError.risk();
  if (code === -509 || code === 21070 || code === 21540) throw new PlatformError('rateLimited', `B 站提示操作太频繁：${message}`);
  if (code === -403 && /封|禁/.test(message)) throw new PlatformError('accountBanned', `B 站账号受限：${message}`);
  throw PlatformError.failed(`${what}失败：${message}`);
}

async function getJSON(cookie: string, url: string, what: string): Promise<Record<string, any>> {
  const response = await fetch(url, { headers: headers(cookie), signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 412) throw PlatformError.risk();
  const payload = await response.json().catch(() => ({ code: -1, message: `HTTP ${response.status}` }));
  return unwrap(payload, what);
}

async function postJSON(cookie: string, url: string, body: unknown, what: string): Promise<Record<string, any>> {
  const response = await fetch(url, {
    method: 'POST', body: JSON.stringify(body),
    headers: headers(cookie, { 'Content-Type': 'application/json;charset=UTF-8' }), signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw PlatformError.network(); });
  const payload = await response.json().catch(() => ({ code: -1, message: `HTTP ${response.status}` }));
  return unwrap(payload, what);
}

export async function identifyBilibili(partition: string): Promise<Profile | null> {
  const cookie = await platformCookieHeader(partition, 'bilibili');
  if (!cookieValue(cookie, 'SESSDATA')) return null;
  let nav: Record<string, any>;
  try {
    nav = await getJSON(cookie, `${API}/x/web-interface/nav`, '读取 B 站资料');
  } catch (error) {
    if (error instanceof PlatformError && error.kind === 'loginRequired') return null;
    throw error;
  }
  const uid = nav.mid;
  if (!nav.isLogin || !uid || String(uid) === '0') return null;
  return {
    uid: String(uid), nickname: String(nav.uname ?? `B 站用户 ${uid}`),
    avatarUrl: typeof nav.face === 'string' ? nav.face.replace(/^http:/, 'https:') : null,
    handle: String(uid),
  };
}

export async function checkBilibili(account: AccountRef) {
  const profile = await identifyBilibili(account.partition).catch(e => {
    if (e instanceof PlatformError && e.kind === 'loginRequired') return null;
    throw e;
  });
  if (!profile) return { status: 'expired' as const, detail: 'B 站没有认出登录用户' };
  return { status: 'ok' as const, detail: 'B 站接口可访问', profile };
}

interface Bucket { auth: string; bizId: number; chunkSize: number; url: string; filename: string }

async function preupload(cookie: string, file: string, size: number): Promise<Bucket> {
  const query = new URLSearchParams({
    probe_version: '20221109', upcdn: 'bda2', zone: 'cs', name: basename(file), size: String(size),
    r: 'upos', profile: 'ugcupos/bup', ssl: '0', version: '2.11.0', build: '2110000',
  });
  const response = await fetch(`${MEMBER}/preupload?${query}`, { headers: headers(cookie), signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw PlatformError.network(); });
  if (response.status === 401 || response.status === 403) throw PlatformError.loginRequired();
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (Number(data.OK) !== 1) {
    if (Number(data.code) === -101) throw PlatformError.loginRequired();
    throw PlatformError.failed(`B 站预上传失败：${data.message ?? data.msg ?? `HTTP ${response.status}`}`);
  }
  const auth = data.auth, endpoint = data.endpoint, uposUri = data.upos_uri, bizId = Number(data.biz_id);
  if (!auth || !endpoint || !uposUri || !Number.isFinite(bizId)) throw PlatformError.failed('B 站预上传没有返回 auth / endpoint / upos_uri / biz_id');
  const path = String(uposUri).replace(/^upos:\/\//, '');
  const name = path.split('/').pop() ?? path;
  return {
    auth, bizId, chunkSize: Number(data.chunk_size) || 10 * 1024 * 1024,
    url: `${String(endpoint).startsWith('http') ? '' : 'https:'}${endpoint}/${path}`,
    filename: name.replace(/\.[^.]+$/, ''),
  };
}

async function uposUpload(bucket: Bucket, file: string, size: number) {
  const auth = { 'X-Upos-Auth': bucket.auth, 'User-Agent': UA };
  const init = await fetch(`${bucket.url}?uploads&output=json`, { method: 'POST', headers: auth, signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw PlatformError.network(); });
  const initData = await init.json().catch(() => ({})) as Record<string, any>;
  const uploadId = initData.upload_id;
  if (!uploadId) throw PlatformError.failed(`B 站上传初始化失败：${JSON.stringify(initData).slice(0, 200)}`);
  const chunks = Math.ceil(size / bucket.chunkSize);
  const parts: Array<{ partNumber: number; eTag: string }> = [];
  const fd = openSync(file, 'r');
  try {
    for (let chunk = 0; chunk < chunks; chunk++) {
      const start = chunk * bucket.chunkSize;
      const length = Math.min(bucket.chunkSize, size - start);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, start);
      const query = new URLSearchParams({
        partNumber: String(chunk + 1), uploadId: String(uploadId), chunk: String(chunk), chunks: String(chunks),
        size: String(length), start: String(start), end: String(start + length), total: String(size),
      });
      let lastError = '';
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const response = await fetch(`${bucket.url}?${query}`, {
            method: 'PUT', body: buffer, headers: { ...auth, 'Content-Type': 'application/octet-stream' },
            signal: AbortSignal.timeout(5 * 60_000),
          });
          if (response.ok) done = true;
          else lastError = `HTTP ${response.status}`;
        } catch (error) { lastError = (error as Error).message; }
      }
      if (!done) throw PlatformError.failed(`B 站视频分片 ${chunk + 1}/${chunks} 上传失败：${lastError}`);
      parts.push({ partNumber: chunk + 1, eTag: 'etag' });
    }
  } finally { closeSync(fd); }
  const query = new URLSearchParams({ output: 'json', name: basename(file), profile: 'ugcupos/bup', uploadId: String(uploadId), biz_id: String(bucket.bizId) });
  const complete = await fetch(`${bucket.url}?${query}`, {
    method: 'POST', body: JSON.stringify({ parts }), headers: { ...auth, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(120_000),
  }).catch(() => { throw PlatformError.network(); });
  const result = await complete.json().catch(() => ({})) as Record<string, any>;
  if (Number(result.OK) !== 1) throw PlatformError.failed(`B 站上传合并失败：${JSON.stringify(result).slice(0, 200)}`);
}

async function uploadCover(cookie: string, csrf: string, file: string): Promise<string> {
  const mime = COVER_MIME[extname(file).toLowerCase()];
  if (!mime) throw PlatformError.failed('封面只支持 jpg / png / webp');
  const body = new URLSearchParams({ csrf, cover: `data:${mime};base64,${readFileSync(file).toString('base64')}` });
  const response = await fetch(`${MEMBER}/x/vu/web/cover/up?ts=${Date.now()}`, {
    method: 'POST', body, headers: headers(cookie, { 'Content-Type': 'application/x-www-form-urlencoded' }), signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw PlatformError.network(); });
  const data = unwrap(await response.json().catch(() => ({ code: -1, message: `HTTP ${response.status}` })), '上传 B 站封面');
  const url = data.url;
  if (!url) throw PlatformError.failed('B 站封面上传没有返回地址');
  return String(url);
}

export async function publishBilibili(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('bilibili', pkg);
  const invalid = checkPackage('bilibili', draft);
  if (invalid) throw PlatformError.failed(invalid);
  const size = statSync(pkg.video).size;
  if (!size) throw PlatformError.failed('视频文件是空的');
  const cookie = await platformCookieHeader(account.partition, 'bilibili');
  const csrf = cookieValue(cookie, 'bili_jct');
  if (!cookieValue(cookie, 'SESSDATA') || !csrf) throw PlatformError.loginRequired();
  const bucket = await preupload(cookie, pkg.video, size);
  await uposUpload(bucket, pkg.video, size);
  const cover = pkg.cover ? await uploadCover(cookie, csrf, pkg.cover) : '';
  const data = await postJSON(cookie, `${MEMBER}/x/vu/web/add/v3?ts=${Date.now()}&csrf=${encodeURIComponent(csrf)}`, {
    copyright: 1, source: '', tid: 21, cover, title: draft.title, desc_format_id: 0, desc: draft.body,
    dynamic: '', subtitle: { open: 0, lan: '' }, tag: draft.tags.join(','),
    videos: [{ filename: bucket.filename, title: '', desc: '', cid: bucket.bizId }],
    open_subtitle: false, interactive: 0, dolby: 0, lossless_music: 0, no_reprint: 1,
    is_only_self: 0, up_selection_reply: false, up_close_reply: false, up_close_danmu: false, csrf,
  }, 'B 站投稿');
  const bvid = data.bvid;
  return {
    id: bvid ? String(bvid) : data.aid ? String(data.aid) : null,
    url: bvid ? `https://www.bilibili.com/video/${bvid}` : null,
  };
}
