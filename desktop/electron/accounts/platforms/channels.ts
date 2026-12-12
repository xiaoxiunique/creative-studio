/// 来源：薯薯桌面版 src/main/platforms/channels/{adapter,publish}.ts。
import { existsSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { checkPackage, draftFor } from '../../../server/publish/targets';
import { connectToApp, pageByTargetId, PublishStepError } from '../browser';
import { cookies, evaluate, loadPage, withWorker, workerTargetId } from '../ports';
import { PlatformError, sleep, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 视频号：登录态看 weixin.qq.com 的 sessionid + wxuin，页面认人；发表按「视频号助手」网页操作，
/// 以 post_create 的响应（errCode 0）为准。网页没有「仅自己可见」。表单在 wujie 微前端 shadow DOM 里。

const HOME = 'https://channels.weixin.qq.com/platform/home';
const CREATE = 'https://channels.weixin.qq.com/platform/post/create';
const UPLOAD_LIMIT_MS = 60 * 60_000;
const NO_NAME = '视频号账号';

export async function inspectChannels(contents: import('electron').WebContents, partition: string) {
  const list = await cookies(partition, 'weixin.qq.com');
  const value = (name: string) => list.find(c => c.name === name && c.value)?.value;
  const wxuin = value('wxuin');
  if (!value('sessionid') || !wxuin) return { kind: 'signedOut' as const };
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = contents.getURL();
    const path = url ? new URL(url).pathname : null;
    if (path?.startsWith('/login')) return { kind: 'signedOut' as const };
    let text: string | null = null;
    try { text = await evaluate<string>(contents, "return document.body ? document.body.innerText : ''"); } catch { text = null; }
    if (text !== null && attempt > 1 && path?.startsWith('/platform') && text.length > 20) {
      const handle = text.match(/视频号ID\s*[:：]?\s*([A-Za-z0-9_-]+)/)?.[1] ?? null;
      const nickname = nameNear(handle, text) ?? handle ?? NO_NAME;
      return { kind: 'signedIn' as const, profile: { uid: handle ?? wxuin, nickname, avatarUrl: null, handle } as Profile };
    }
    await sleep(1_000);
  }
  return { kind: 'unknown' as const };
}

function nameNear(handle: string | null, text: string): string | null {
  if (!handle) return null;
  const index = text.indexOf(handle);
  if (index < 0) return null;
  return text.slice(0, index).split('\n').map(line => line.trim()).reverse()
    .find(line => line && line.length < 40 && !line.includes('视频号ID') && line !== '申请认证') ?? null;
}

export async function checkChannels(account: AccountRef) {
  return withWorker(account, async contents => {
    await loadPage(contents, HOME, 30_000);
    const state = await inspectChannels(contents, account.partition);
    if (state.kind === 'signedOut') return { status: 'expired' as const, detail: '视频号后台要求重新登录' };
    if (state.kind === 'unknown') return { status: 'error' as const, detail: '视频号页面未显示可识别的登录状态' };
    if (account.handle && state.profile.handle && account.handle !== state.profile.handle)
      return { status: 'error' as const, detail: '会话对应的视频号发生了变化' };
    return { status: 'ok' as const, detail: '视频号后台可访问', profile: state.profile };
  });
}

export async function publishChannels(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('channels', pkg);
  const invalid = checkPackage('channels', draft);
  if (invalid) throw PlatformError.failed(invalid);
  if (!existsSync(pkg.video)) throw PlatformError.failed(`找不到视频：${pkg.video}`);
  return withWorker(account, async () => {
    const targetId = workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed('后台页没有准备好');
    const browser = await connectToApp();
    try {
      return await run(await pageByTargetId(browser, targetId), {
        video: pkg.video, desc: draft.body, shortTitle: draft.shortTitle,
      });
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

async function run(page: Page, draft: { video: string; desc: string; shortTitle: string | null }): Promise<PublishOutcome> {
  let step = '打开发表页';
  try {
    await page.goto(CREATE, { waitUntil: 'domcontentloaded' });
    const fileInput = page.locator('input[type="file"][accept*="video"]').first();
    const ready = await fileInput.waitFor({ state: 'attached', timeout: 30_000 }).then(() => true, () => false);
    if (/\/login/.test(page.url())) throw PlatformError.loginRequired();
    if (!ready) throw PlatformError.failed('发表页 30 秒内没有加载出来');
    step = '上传视频';
    await fileInput.setInputFiles(draft.video);
    step = '填描述';
    const editor = page.locator('.input-editor').first();
    await editor.click();
    await page.keyboard.type(draft.desc, { delay: 15 });
    await page.keyboard.press('Escape').catch(() => {});
    if (draft.shortTitle) {
      step = '填短标题';
      await page.getByPlaceholder('填写短标题有机会获得更多流量').fill(draft.shortTitle);
    }
    step = '不显示位置';
    await page.locator('.position-display-wrap').first().click();
    await page.getByText('不显示位置', { exact: true }).first().click();
    step = '等视频上传完';
    const publishButton = page.getByRole('button', { name: '发表', exact: true });
    await waitUntilReady(page, publishButton);
    step = '发表';
    const created = page.waitForResponse(r => r.url().includes('post/post_create'), { timeout: UPLOAD_LIMIT_MS });
    await publishButton.click();
    const direct = page.getByRole('button', { name: '直接发表', exact: true });
    let done = false;
    void created.then(() => { done = true; }, () => { done = true; });
    while (!done) {
      if (await direct.isVisible().catch(() => false)) await direct.click().catch(() => {});
      await Promise.race([created.catch(() => {}), sleep(1_000)]);
    }
    const response = await created;
    const body = await response.json().catch(() => ({} as Record<string, any>));
    if (!response.ok() || body.errCode !== 0)
      throw new Error(`发表接口返回 HTTP ${response.status()}，errCode ${body.errCode ?? '无'} ${body.errMsg ?? ''}`.trim());
    const objectId = body.data?.objectId ?? body.data?.exportId ?? null;
    return { id: objectId ? String(objectId) : null, url: null };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PublishStepError(step, (error as Error).message.split('\n')[0]);
  }
}

async function isReady(page: Page, button: ReturnType<Page['getByRole']>) {
  const className = (await button.getAttribute('class').catch(() => '')) ?? '';
  if (className.includes('disabled') || !(await button.isEnabled().catch(() => false))) return false;
  const busy = await page.locator('.media-progress:visible').count().catch(() => 0)
    || await page.getByText('正在处理文件').filter({ visible: true }).count().catch(() => 0);
  return !busy;
}

async function waitUntilReady(page: Page, button: ReturnType<Page['getByRole']>) {
  const deadline = Date.now() + UPLOAD_LIMIT_MS;
  while (Date.now() < deadline) {
    if (await isReady(page, button)) return;
    await sleep(2_000);
  }
  throw new Error(`视频 ${UPLOAD_LIMIT_MS / 60_000} 分钟还没处理完`);
}
