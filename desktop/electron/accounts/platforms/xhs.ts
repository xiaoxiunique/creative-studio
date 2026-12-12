import { existsSync } from 'node:fs';
import type { Page, Response } from 'playwright-core';
import { draftFor, checkPackage } from '../../../server/publish/targets';
import { connectToApp, pageByTargetId, PublishStepError } from '../browser';
import { loadPage, withWorker, workerTargetId, evaluate } from '../ports';
import { PlatformError, sleep, type AccountRef, type PackageInput, type Profile, type PublishOutcome } from '../types';

/// 小红书：登录 / 检测用账号分区里的 explore 页自己发起的 user/me；发布在创作者平台网页里操作，
/// 和薯薯桌面版一样（选择器见下）。不走接口自签，签名器、资源都不需要。
/// 文件 input.upload-input；封面 .cover-edit-entry → .cover-modal；标题 input.d-text[placeholder*=标题]；
/// 正文 div.tiptap.ProseMirror；「发布」在 <xhs-publish-btn> 的 shadow DOM 里，按布局点坐标。

const PUBLISH_URL = 'https://creator.xiaohongshu.com/publish/publish?source=official';
const UPLOAD_LIMIT_MS = 60 * 60_000;

const CURRENT_USER_SCRIPT = `
  const unwrap = (v) => v && typeof v === 'object' && ('_rawValue' in v || '_value' in v) ? (v._rawValue ?? v._value) : v;
  const img = (v) => typeof v === 'string' && v ? (v.startsWith('//') ? 'https:' + v : v) : null;
  let u = unwrap(window.__INITIAL_STATE__?.user?.userInfo);
  if (!(u && u.userId && !u.guest)) {
    u = null;
    try {
      const r = await fetch('https://edith.xiaohongshu.com/api/sns/web/v2/user/me', { credentials: 'include' });
      const d = (await r.json())?.data;
      if (d && d.user_id && !d.guest) u = { userId: d.user_id, nickname: d.nickname, images: d.images || d.imageb, redId: d.red_id };
    } catch (_) {}
  }
  if (!u) return null;
  return { uid: u.userId, nickname: u.nickname, avatar: img(u.images || u.imageb || u.image), handle: u.redId || u.red_id };
`;

export async function identifyXhs(contents: import('electron').WebContents): Promise<Profile | null> {
  const user = await evaluate<Record<string, any> | null>(contents, CURRENT_USER_SCRIPT).catch(() => null);
  const uid = user?.uid ? String(user.uid) : '';
  if (!uid || uid === '0' || !user?.nickname) return null;
  return { uid, nickname: String(user.nickname), avatarUrl: user.avatar ?? null, handle: user.handle ?? null };
}

export async function checkXhs(account: AccountRef) {
  return withWorker(account, async contents => {
    await loadPage(contents, 'https://www.xiaohongshu.com/explore', 30_000);
    const profile = await identifyXhs(contents);
    if (!profile) return { status: 'expired' as const, detail: '小红书页面没有认出登录用户' };
    return { status: 'ok' as const, detail: '账号页面可访问', profile };
  });
}

const squash = (s: string) => s.replace(/\s+/g, '');

function publishButtonPoint(box: { x: number; y: number; width: number; height: number }) {
  return { x: box.x + box.width / 2 + 12 + 60, y: box.y + box.height / 2 };
}

export async function publishXhs(account: AccountRef, pkg: PackageInput): Promise<PublishOutcome> {
  const draft = draftFor('xiaohongshu', pkg);
  const invalid = checkPackage('xiaohongshu', draft);
  if (invalid) throw PlatformError.failed(invalid);
  if (!existsSync(pkg.video)) throw PlatformError.failed(`找不到视频：${pkg.video}`);
  if (pkg.cover && !existsSync(pkg.cover)) throw PlatformError.failed(`找不到封面：${pkg.cover}`);
  return withWorker(account, async () => {
    const targetId = workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed('后台页没有准备好');
    const browser = await connectToApp();
    try {
      return await run(await pageByTargetId(browser, targetId), { ...draft, video: pkg.video, cover: pkg.cover ?? null });
    } finally {
      await browser.close().catch(() => {});
    }
  });
}

async function run(page: Page, draft: { title: string; body: string; video: string; cover: string | null }): Promise<PublishOutcome> {
  let step = '打开发布页';
  const onDialog = (dialog: { accept(): Promise<void> }) => { dialog.accept().catch(() => {}); };
  page.on('dialog', onDialog);
  try {
    await page.goto(PUBLISH_URL, { waitUntil: 'domcontentloaded' });
    await ensureLoggedIn(page);
    step = '选择视频文件';
    await page.locator('input.upload-input').first().setInputFiles(draft.video);
    const title = page.locator("input.d-text[placeholder*='标题']").first();
    await title.waitFor({ timeout: 60_000 }).catch(async () => {
      throw new Error(`选了文件 60 秒没出现编辑表单${await pageMessage(page)}`);
    });
    if (draft.cover) {
      step = '设封面';
      await setCover(page, draft.cover);
    }
    step = '填标题';
    await title.fill(draft.title);
    if ((await title.inputValue()) !== draft.title) throw new Error('标题没有填上');
    if (draft.body) {
      step = '填正文';
      await pasteText(page, draft.body);
    }
    step = '等视频上传完';
    await waitUploaded(page);
    step = '核对标题正文';
    if ((await title.inputValue()) !== draft.title) {
      await title.fill(draft.title);
      if ((await title.inputValue()) !== draft.title) throw new Error('标题被清空了，补填也没填上');
    }
    if (draft.body && squash(await page.locator('div.tiptap.ProseMirror').first().innerText()) !== squash(draft.body)) {
      throw new Error('正文和要发的不一致');
    }
    step = '发布';
    const noteId = await submit(page);
    return { id: noteId, url: noteId ? `https://www.xiaohongshu.com/explore/${noteId}` : null };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PublishStepError(step, (error as Error).message.split('\n')[0]);
  } finally {
    page.off('dialog', onDialog);
  }
}

async function ensureLoggedIn(page: Page) {
  const first = await page.locator('input.upload-input').first().waitFor({ state: 'attached', timeout: 45_000 })
    .then(() => 'ready').catch(() => 'timeout');
  if (page.url().includes('/login')) throw PlatformError.loginRequired();
  if (first === 'timeout') throw PlatformError.failed(`创作服务平台 45 秒内没有加载出来${await pageMessage(page)}`);
}

async function setCover(page: Page, cover: string) {
  await page.locator('.cover-edit-entry').first().evaluate(el => (el as HTMLElement).click());
  const modal = page.locator('.cover-modal');
  await modal.locator('.upload-btn input[type=file]').setInputFiles(cover);
  await page.waitForTimeout(3_000);
  await modal.getByRole('button', { name: '完成' }).click();
  await modal.waitFor({ state: 'hidden', timeout: 30_000 });
}

async function pasteText(page: Page, text: string) {
  const editor = page.locator('div.tiptap.ProseMirror').first();
  await editor.click();
  await editor.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', String(value));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  if (squash(await editor.innerText()) !== squash(text)) throw new Error('正文没有填全');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.locator('[data-tippy-root]').filter({ visible: true }).first()
    .waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
}

async function waitUploaded(page: Page) {
  const deadline = Date.now() + UPLOAD_LIMIT_MS;
  while (Date.now() < deadline) {
    const card = await page.locator('.cover-container').first().innerText().catch(() => '');
    const disabled = await page.locator('xhs-publish-btn').getAttribute('submit-disabled').catch(() => null);
    if (!/上传中|处理中|\d+%/.test(card) && disabled !== 'true') return;
    await page.waitForTimeout(2_000);
  }
  throw new Error('视频 60 分钟没有传完');
}

async function submit(page: Page): Promise<string | null> {
  const host = page.locator('xhs-publish-btn').first();
  const box = await host.boundingBox();
  if (!box) throw new Error('没找到「发布」按钮');
  if ((await host.getAttribute('submit-disabled')) === 'true') throw new Error(`「发布」是灰的${await pageMessage(page)}`);
  let noteId: string | null = null;
  const onResponse = (response: Response) => {
    if (response.request().method() !== 'POST' || !/xiaohongshu\.com\/.*note/.test(response.url())) return;
    response.json().then((body) => {
      const id = body?.data?.id ?? body?.data?.note_id;
      if (id) noteId ??= String(id);
    }).catch(() => {});
  };
  page.on('response', onResponse);
  try {
    const before = page.url();
    const { x, y } = publishButtonPoint(box);
    await page.mouse.click(x, y);
    const left = await page.waitForURL(url => url.toString() !== before, { timeout: 60_000 }).then(() => true).catch(() => false);
    if (!left) throw new Error(`点了发布 60 秒没有跳走${await pageMessage(page)}`);
    await page.waitForTimeout(1_000);
    return noteId;
  } finally {
    page.off('response', onResponse);
  }
}

async function pageMessage(page: Page): Promise<string> {
  const texts = await page.locator('.d-toast, [class*=toast], .d-modal:visible, [class*=error-text]').allInnerTexts().catch(() => []);
  const text = texts.map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
  return text ? `；页面上：${text.slice(0, 200)}` : '';
}

export { sleep };
