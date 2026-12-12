/// 来源：薯薯桌面版 src/main/platforms/weibo/{client,publishVideo}.ts。
import { existsSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { draftFor, checkPackage } from '../../../server/publish/targets';
import { connectToApp, pageByTargetId, PublishStepError } from '../browser';
import { cookies, cookieValue, type Cookie } from '../ports';
import { withWorker, workerTargetId } from '../ports';
import { PlatformError, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 微博：Cookie 来自账号分区，带 X-XSRF-TOKEN 调 ajax 认人；发视频在 weibo.com 首页发博框里操作，
/// 以 /ajax/statuses/update 的响应为准。不自己调上传接口。

const HOST = 'https://weibo.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DOMAINS = ['weibo.com', 'sina.com.cn', 'weibo.cn'];
const TEXT_MAX = 2000;
const UPLOAD_LIMIT_MS = 60 * 60_000;

function mergeCookies(jars: Record<string, Cookie[]>, first: string): string {
  const order = [first, ...DOMAINS.filter(d => d !== first)];
  const picked = new Map<string, string>();
  for (const domain of [...order].reverse()) {
    for (const cookie of jars[domain] ?? []) if (cookie.value) picked.set(cookie.name, cookie.value);
  }
  return [...picked.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function weiboCookie(partition: string): Promise<string> {
  const jars: Record<string, Cookie[]> = {};
  for (const domain of DOMAINS) jars[domain] = await cookies(partition, domain);
  return mergeCookies(jars, 'weibo.com');
}

async function call(cookie: string, url: string): Promise<Record<string, any>> {
  const xsrf = cookieValue(cookie, 'XSRF-TOKEN');
  const response = await fetch(url, {
    headers: {
      'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: HOST + '/', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookie,
      ...(xsrf ? { 'X-XSRF-TOKEN': xsrf } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw PlatformError.network(); });
  const text = await response.text();
  if (response.status === 401 || response.status === 403) throw PlatformError.risk();
  if (/passport\.weibo\.com|login\.sina|retcode=6102|登录已过期|请先登录/i.test(text)) throw PlatformError.loginRequired();
  try { return JSON.parse(text); } catch { throw PlatformError.failed(`微博接口返回非 JSON（HTTP ${response.status}）`); }
}

export async function identifyWeibo(partition: string): Promise<Profile | null> {
  const cookie = await weiboCookie(partition);
  if (!cookieValue(cookie, 'SUB')) return null;
  const groups = await call(cookie, `${HOST}/ajax/feed/allGroups`);
  let uid: string | null = null;
  for (const group of Array.isArray(groups.groups) ? groups.groups : []) {
    for (const entry of Array.isArray(group?.group) ? group.group : []) {
      if (entry?.uid) { uid = String(entry.uid); break; }
    }
    if (uid) break;
  }
  if (!uid) return null;
  const payload = await call(cookie, `${HOST}/ajax/profile/info?uid=${encodeURIComponent(uid)}`);
  const user = payload?.data?.user ?? {};
  const realUid = user.idstr ?? user.id;
  const nickname = user.screen_name;
  if (!realUid || !nickname) return null;
  const avatar = user.avatar_large ?? user.profile_image_url;
  return {
    uid: String(realUid), nickname: String(nickname),
    avatarUrl: typeof avatar === 'string' ? avatar.replace(/^http:/, 'https:') : null,
    handle: String(realUid),
  };
}

export async function checkWeibo(account: AccountRef) {
  const profile = await identifyWeibo(account.partition).catch(e => {
    if (e instanceof PlatformError && e.kind === 'loginRequired') return null;
    throw e;
  });
  if (!profile) return { status: 'expired' as const, detail: '微博没有认出登录用户' };
  return { status: 'ok' as const, detail: '微博接口可访问', profile };
}

export async function publishWeibo(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('weibo', pkg);
  const invalid = checkPackage('weibo', draft);
  if (invalid) throw PlatformError.failed(invalid);
  const text = draft.body.slice(0, TEXT_MAX);
  if (!existsSync(pkg.video)) throw PlatformError.failed(`找不到视频：${pkg.video}`);
  return withWorker(account, async () => {
    const targetId = workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed('后台页没有准备好');
    const browser = await connectToApp();
    try {
      const page = await pageByTargetId(browser, targetId);
      const mid = await run(page, text, pkg.video);
      return { id: mid, url: mid ? `https://weibo.com/detail/${mid}` : null };
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

async function run(page: Page, text: string, video: string): Promise<string | null> {
  let step = '打开微博首页';
  try {
    await page.goto(HOST, { waitUntil: 'domcontentloaded' });
    if (/passport|login/.test(page.url())) throw PlatformError.loginRequired();
    const box = page.locator('textarea').first();
    await box.waitFor({ timeout: 30_000 });
    step = '上传视频';
    const uploaded = page.waitForResponse(
      r => r.url().includes('/2/fileplatform/check.json') && (r.request().postData() ?? '').includes('action=finish'),
      { timeout: UPLOAD_LIMIT_MS },
    );
    await page.locator('input[type=file]').first().setInputFiles(video);
    const finished = await (await uploaded).json().catch(() => ({} as Record<string, any>));
    if (finished.result !== true) throw new Error(`上传没有完成：${JSON.stringify(finished).slice(0, 160)}`);
    step = '写正文';
    await box.fill(text);
    step = '发送';
    const updated = page.waitForResponse(r => r.url().includes('/ajax/statuses/update'), { timeout: 60_000 });
    await page.getByRole('button', { name: '发送', exact: true }).first().click();
    const onward = page.getByText('继续发布').first();
    if (await onward.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await onward.click();
    const body = await (await updated).json().catch(() => ({} as Record<string, any>));
    if (body.ok !== 1) throw new Error(`发送没成：${body.msg ?? JSON.stringify(body).slice(0, 160)}`);
    const mid = body.data?.idstr ?? body.data?.id;
    return mid ? String(mid) : null;
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PublishStepError(step, (error as Error).message.split('\n')[0]);
  }
}
