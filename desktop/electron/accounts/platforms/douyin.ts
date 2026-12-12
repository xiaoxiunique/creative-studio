/// 来源：薯薯桌面版 src/main/platforms/douyin/publish.ts（选择器与发布流程按原实现移植）。
import { existsSync } from 'node:fs';
import type { Locator, Page, Response } from 'playwright-core';
import { draftFor, checkPackage } from '../../../server/publish/targets';
import { connectToApp, pageByTargetId, PublishStepError } from '../browser';
import { evaluate, loadPage, showWorker, withWorker, workerTargetId } from '../ports';
import { PlatformError, sleep, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 抖音：发布在账号自己的创作者中心页面里操作，页面安全 SDK（bdms / secsdk）自己补 a_bogus、msToken、
/// CSRF；以 create_v2 的响应（status_code 0 + item_id）为准。不自己调接口，否则登录态会被判成盗用。

const UPLOAD_LIMIT_MS = 60 * 60_000;
const VERIFY_LIMIT_MS = 10 * 60_000;

const CURRENT_USER_SCRIPT = `
  if (location.hostname !== 'creator.douyin.com' || /login|passport/.test(location.href)) return null;
  try {
    const r = await fetch('/web/api/media/user/info/', { credentials: 'include' });
    const j = await r.json();
    return j && j.status_code === 0 && j.user && j.user.uid ? j.user : null;
  } catch (_) { return null; }
`;

export function profileFrom(user: Record<string, any>): Profile | null {
  const uid = user?.uid ?? user?.userId ?? user?.user_id;
  if (!uid) return null;
  const avatar = user.avatar_thumb?.url_list?.[0] ?? user.avatarThumb?.urlList?.[0] ?? user.avatar_thumb?.url_list?.[0];
  return {
    uid: String(uid),
    nickname: String(user.nickname ?? user.nick_name ?? user.name ?? '抖音账号'),
    avatarUrl: typeof avatar === 'string' ? avatar : null,
    handle: user.unique_id ? String(user.unique_id) : null,
  };
}

export async function identifyDouyin(contents: import('electron').WebContents): Promise<Profile | null> {
  const user = await evaluate<Record<string, any> | null>(contents, CURRENT_USER_SCRIPT).catch(() => null);
  return user ? profileFrom(user) : null;
}

export async function checkDouyin(account: AccountRef) {
  return withWorker(account, async contents => {
    await loadPage(contents, 'https://creator.douyin.com/creator-micro/home', 30_000);
    let profile = await identifyDouyin(contents);
    for (let i = 0; i < 4 && !profile; i++) {
      await sleep(1_200);
      profile = await identifyDouyin(contents);
    }
    if (/passport|login/.test(contents.getURL())) return { status: 'expired' as const, detail: '抖音要求重新登录' };
    if (!profile) return { status: 'expired' as const, detail: '创作者中心没有认出登录用户' };
    return { status: 'ok' as const, detail: '创作者中心可访问', profile };
  });
}

export async function publishDouyin(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('douyin', pkg);
  const invalid = checkPackage('douyin', draft);
  if (invalid) throw PlatformError.failed(invalid);
  if (!existsSync(pkg.video)) throw PlatformError.failed(`找不到视频：${pkg.video}`);
  return withWorker(account, async () => {
    const targetId = workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed('后台页没有准备好');
    const browser = await connectToApp();
    try {
      const page = await pageByTargetId(browser, targetId);
      return await runVideo(page, account, { ...draft, visibility: pkg.visibility }, pkg.video);
    } finally {
      showWorker(account.id, false);
      await browser.close().catch(() => {});
    }
  });
}

async function runVideo(page: Page, account: AccountRef, draft: { title: string; body: string; visibility?: 'public' | 'private' }, video: string): Promise<PublishOutcome> {
  let step = '打开发布页';
  try {
    await page.goto('https://creator.douyin.com/creator-micro/content/upload', { waitUntil: 'domcontentloaded' });
    const fileInput = page.locator('input[type="file"]').first();
    await ensureLoggedIn(page, fileInput);
    step = '上传视频';
    await fileInput.setInputFiles(video);
    await page.waitForURL(/\/content\/post\/video/, { timeout: 60_000 });
    step = '填标题';
    if (draft.title) await page.getByPlaceholder('填写作品标题，为作品获得更多流量').fill(draft.title);
    step = '填文案';
    if (draft.body) {
      const editor = page.locator('[contenteditable="true"]').first();
      await editor.click();
      await page.keyboard.type(draft.body, { delay: 20 });
      await page.getByText(`${[...draft.body].length} / 1000`).waitFor({ timeout: 10_000 });
    }
    step = '选可见范围';
    const visibility = draft.visibility === 'private' ? '仅自己可见' : '公开';
    const option = page.getByRole('checkbox', { name: visibility, exact: true });
    await option.waitFor({ timeout: 15_000 });
    await option.click();
    if (!(await option.isChecked())) throw new Error(`「${visibility}」没有选上`);
    step = '等视频上传完';
    await page.getByText('上传过程中请不要删除').first().waitFor({ state: 'detached', timeout: UPLOAD_LIMIT_MS });
    await page.getByText('重新上传', { exact: true }).first().waitFor({ timeout: 60_000 });
    await page.getByText(/检测中\d+%/).first().waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {});
    step = '提交';
    const itemId = await submit(page, account);
    return { id: itemId, url: itemId ? `https://www.douyin.com/video/${itemId}` : null };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PublishStepError(step, (error as Error).message.split('\n')[0]);
  }
}

async function ensureLoggedIn(page: Page, ready: Locator) {
  const login = page.getByText('扫码登录').first();
  const first = await Promise.race([
    ready.waitFor({ state: 'attached', timeout: 30_000 }).then(() => 'ready'),
    login.waitFor({ timeout: 30_000 }).then(() => 'login'),
  ]).catch(() => 'timeout');
  if (first === 'login' || /passport/.test(page.url())) throw PlatformError.loginRequired();
  if (first === 'timeout') throw PlatformError.failed('发布页 30 秒内没有加载出来');
}

/** 抖音有时要求短信验证「确认是本人操作」：把后台页亮出来，等用户在页面里输入验证码。 */
async function submit(page: Page, account: AccountRef): Promise<string> {
  const isCreate = (r: Response) => r.url().includes('/web/api/media/aweme/create_v2/') && r.request().method() === 'POST';
  const publishButton = page.getByRole('button', { name: '发布', exact: true });
  const verify = page.getByText('接收短信验证码').first();
  const created = page.waitForResponse(isCreate, { timeout: 60_000 });
  await publishButton.click();
  let response = await created;
  let body = await response.json().catch(() => ({} as Record<string, any>));
  if (body.status_code !== 0 && await verify.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    showWorker(account.id, true);
    const deadline = Date.now() + VERIFY_LIMIT_MS;
    let retried = false;
    while (Date.now() < deadline) {
      response = await page.waitForResponse(isCreate, { timeout: Math.max(1_000, deadline - Date.now()) })
        .catch(() => null as unknown as Response);
      if (!response) break;
      body = await response.json().catch(() => ({} as Record<string, any>));
      if (body.status_code === 0) break;
      if (!retried && !(await verify.isVisible().catch(() => false))) {
        retried = true;
        await publishButton.click().catch(() => {});
      }
    }
    if (body.status_code !== 0) throw new Error(`抖音要求短信验证（确认本人操作），${VERIFY_LIMIT_MS / 60_000} 分钟内没有完成，请验证后重发`);
  }
  if (response.status() !== 200 || body.status_code !== 0) {
    throw new Error(`发布接口返回 HTTP ${response.status()}，status_code ${body.status_code ?? '无'} ${body.status_msg ?? ''}`.trim());
  }
  await page.waitForURL(/\/content\/manage/, { timeout: 30_000 }).catch(() => {});
  return String(body.item_id);
}
