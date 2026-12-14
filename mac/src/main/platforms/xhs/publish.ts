import { existsSync, statSync } from "node:fs";
import type { Page, Response } from "playwright-core";
import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { log } from "../../log";
import { PlatformError, str } from "../common";
import { connectToApp, pageByTargetId, PublishStepError } from "../douyin/publish";

/// 小红书发布：在账号的后台页里按创作服务平台网页操作，不走接口自签。
/// creator.xiaohongshu.com/publish/publish → 视频直接选文件（图文先点「上传图文」）→（视频）「编辑封面」弹框里上传封面 →
/// 标题 → 正文（粘贴进去，逐字输入时 # 会弹话题联想）→ 可见范围 →（定时发布）→ 等视频传完 →「发布」。
/// 选择器（页面改版时先看这里）：文件 input.upload-input；图文页签 .creator-tab「上传图文」；
///   封面 .cover-edit-entry「编辑封面」（悬停封面才显示，后台页里悬停出不来，直接点元素）→ .cover-modal .upload-btn input[type=file] →「完成」；
///   标题 input.d-text[placeholder*=标题]；正文 div.tiptap.ProseMirror；可见范围 .permission-card-select → .custom-option；
///   定时 .post-time-switch-container .d-switch + .date-picker-container input.d-text（「YYYY-MM-DD HH:mm」）。
/// 「发布」在 <xhs-publish-btn> 的封闭 shadow DOM 里，选择器够不着：按它的布局点坐标，
/// 能不能点看宿主的 submit-disabled / submit-loading 属性。

const PUBLISH_URL = "https://creator.xiaohongshu.com/publish/publish?source=official";
/// 大文件上传，最多等这么久
const UPLOAD_LIMIT_MS = 60 * 60_000;

export const TITLE_MAX = 20;
export const DESC_MAX = 1000;
export const IMAGES_MAX = 18;

export interface XhsDraft {
  title: string;
  desc: string;
  /** 图文：本机图片，按顺序；有 video 时不用 */
  images: string[];
  video: string | null;
  /** 视频封面；不传用小红书默认的第一帧 */
  cover: string | null;
  isPrivate: boolean;
  /** 定时发布（毫秒时间戳） */
  postTime: number | null;
  dryRun: boolean;
}

export interface XhsPublishResult {
  dryRun?: boolean;
  /** 发布接口的响应里读到的笔记 id；读不到为 null（笔记照样发出去了，去「笔记管理」里找） */
  noteId: string | null;
  private: boolean;
}

/** 发布前的本地校验 */
export function checkDraft(draft: XhsDraft, now = Date.now()) {
  const title = draft.title.trim();
  if (!title) throw PlatformError.failed("标题不能为空");
  if ([...title].length > TITLE_MAX) throw PlatformError.failed(`标题不能超过 ${TITLE_MAX} 个字`);
  if ([...draft.desc].length > DESC_MAX) throw PlatformError.failed(`正文不能超过 ${DESC_MAX} 个字`);
  const files = draft.video ? [draft.video, ...(draft.cover ? [draft.cover] : [])] : draft.images;
  if (!draft.video && draft.images.length === 0) throw PlatformError.failed("需要 images（图文）或 video（视频）");
  if (!draft.video && draft.images.length > IMAGES_MAX) throw PlatformError.failed(`图片最多 ${IMAGES_MAX} 张`);
  for (const file of files) {
    if (!existsSync(file)) throw PlatformError.failed(`找不到文件：${file}`);
    if (!statSync(file).size) throw PlatformError.failed(`文件是空的：${file}`);
  }
  if (draft.postTime !== null && draft.postTime <= now) throw PlatformError.failed("定时发布的时间要晚于现在");
}

/** 定时发布框里的写法：北京时间「YYYY-MM-DD HH:mm」 */
export function postTimeText(ms: number): string {
  const t = new Date(ms + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/** 「发布」的位置：<xhs-publish-btn> 里两个 120 宽的按钮居中排开、间距 24，右边那个是「发布」 */
export function publishButtonPoint(box: { x: number; y: number; width: number; height: number }) {
  return { x: box.x + box.width / 2 + 12 + 60, y: box.y + box.height / 2 };
}

/** 发布接口的响应里的笔记 id */
export function noteIdOf(body: unknown): string | null {
  const data = (body as Record<string, any> | null)?.data;
  return str(data?.id) ?? str(data?.note_id) ?? null;
}

export function publish(account: Account, draft: XhsDraft): Promise<XhsPublishResult> {
  checkDraft(draft);
  if (draft.dryRun) return Promise.resolve({ dryRun: true, noteId: null, private: draft.isPrivate });
  return ports().page.withWorker(account, async () => {
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    try {
      return await run(await pageByTargetId(browser, targetId), { ...draft, title: draft.title.trim() });
    } finally {
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
  });
}

async function run(page: Page, draft: XhsDraft): Promise<XhsPublishResult> {
  let step = "打开发布页";
  const onDialog = (dialog: { accept(): Promise<void> }) => { dialog.accept().catch(() => {}); };
  page.on("dialog", onDialog);
  try {
    await page.goto(PUBLISH_URL, { waitUntil: "domcontentloaded" });
    await ensureLoggedIn(page);

    if (draft.video) {
      step = "选择视频文件";
      await page.locator("input.upload-input").first().setInputFiles(draft.video);
    } else {
      step = "选择图片";
      await page.locator(".creator-tab", { hasText: "上传图文" }).last().click();
      const input = page.locator('input.upload-input[accept*="png"], input.upload-input[accept*="jpg"]').first();
      await input.waitFor({ state: "attached", timeout: 15_000 });
      await input.setInputFiles(draft.images);
    }
    const title = page.locator("input.d-text[placeholder*='标题']").first();
    await title.waitFor({ timeout: 60_000 }).catch(async () => {
      throw new Error(`选了文件 60 秒没出现编辑表单${await pageMessage(page)}`);
    });

    if (draft.video && draft.cover) {
      step = "设封面";
      await setCover(page, draft.cover);
    }

    step = "填标题";
    await title.fill(draft.title);
    if ((await title.inputValue()) !== draft.title) throw new Error("标题没有填上");

    if (draft.desc) {
      step = "填正文";
      await pasteText(page, draft.desc);
    }

    if (draft.isPrivate) {
      step = "选「仅自己可见」";
      const select = page.locator(".permission-card-select").first();
      await select.click();
      await page.locator(".custom-option", { hasText: "仅自己可见" }).first().click();
      if (!(await select.innerText()).includes("仅自己可见")) throw new Error("「仅自己可见」没有选上");
    }

    if (draft.postTime !== null) {
      step = "设定时发布";
      const text = postTimeText(draft.postTime);
      await page.locator(".post-time-switch-container .d-switch").first().click();
      const input = page.locator(".date-picker-container input.d-text").first();
      await input.waitFor({ timeout: 10_000 });
      await input.fill(text);
      await input.press("Enter");
      if ((await input.inputValue()) !== text) throw new Error(`定时框里是「${await input.inputValue()}」，不是 ${text}`);
    }

    if (draft.video) {
      step = "等视频上传完";
      await waitUploaded(page);
    }

    // 中途的弹层 / 点击可能把标题清掉（实测出过一次标题为空的笔记），点发布前再对一遍
    step = "核对标题正文";
    if ((await title.inputValue()) !== draft.title) {
      await title.fill(draft.title);
      if ((await title.inputValue()) !== draft.title) throw new Error("标题被清空了，补填也没填上");
    }
    if (draft.desc && squash(await page.locator("div.tiptap.ProseMirror").first().innerText()) !== squash(draft.desc)) {
      throw new Error("正文和要发的不一致");
    }

    step = "发布";
    return { noteId: await submit(page), private: draft.isPrivate };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    const message = (error as Error).message.split("\n")[0];
    log.error("XhsPublish", `${step} 失败：${message}`);
    throw new PublishStepError(step, message);
  } finally {
    page.off("dialog", onDialog);
  }
}

/** 等编辑表单出现，或被带去登录页，先到为准 */
async function ensureLoggedIn(page: Page) {
  const first = await page.locator("input.upload-input").first().waitFor({ state: "attached", timeout: 45_000 })
    .then(() => "ready").catch(() => "timeout");
  if (page.url().includes("/login")) throw PlatformError.loginRequired();
  if (first === "timeout") throw PlatformError.failed(`创作服务平台 45 秒内没有加载出来${await pageMessage(page)}`);
}

/** 封面：点「编辑封面」，弹框里上传，点「完成」 */
async function setCover(page: Page, cover: string) {
  // 2026-11 改版后「编辑封面」是悬停封面才显示的浮层，后台页（窗口不显示）里悬停出不来：直接触发它的点击
  await page.locator(".cover-edit-entry").first().evaluate((el) => (el as HTMLElement).click());
  const modal = page.locator(".cover-modal");
  await modal.locator(".upload-btn input[type=file]").setInputFiles(cover);
  await page.waitForTimeout(3_000);
  await modal.getByRole("button", { name: "完成" }).click();
  await modal.waitFor({ state: "hidden", timeout: 30_000 });
}

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * 正文按粘贴进去：逐字输入的话 # 会弹话题联想，把后面的字吞进话题。
 * 粘贴后末尾的 #话题 仍会弹出联想浮层（tippy），它挡在后面的控件上、会吃掉点击，按 Esc 关掉。
 */
async function pasteText(page: Page, text: string) {
  const editor = page.locator("div.tiptap.ProseMirror").first();
  await editor.click();
  await editor.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  if (squash(await editor.innerText()) !== squash(text)) throw new Error("正文没有填全");
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.locator("[data-tippy-root]").filter({ visible: true }).first()
    .waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
}

/** 视频传完：上传卡片里不再有进度 / 「上传中」，「发布」也不再灰着 */
async function waitUploaded(page: Page) {
  const deadline = Date.now() + UPLOAD_LIMIT_MS;
  while (Date.now() < deadline) {
    const card = await page.locator(".cover-container").first().innerText().catch(() => "");
    const disabled = await page.locator("xhs-publish-btn").getAttribute("submit-disabled").catch(() => null);
    if (!/上传中|处理中|\d+%/.test(card) && disabled !== "true") return;
    await page.waitForTimeout(2_000);
  }
  throw new Error("视频 60 分钟没有传完");
}

/** 点「发布」：发布后会跳走（笔记管理 / 发布成功页）；笔记 id 取发布接口的响应 */
async function submit(page: Page): Promise<string | null> {
  const host = page.locator("xhs-publish-btn").first();
  const box = await host.boundingBox();
  if (!box) throw new Error("没找到「发布」按钮");
  if ((await host.getAttribute("submit-disabled")) === "true") throw new Error(`「发布」是灰的${await pageMessage(page)}`);
  let noteId: string | null = null;
  const onResponse = (response: Response) => {
    if (response.request().method() !== "POST" || !/xiaohongshu\.com\/.*note/.test(response.url())) return;
    response.json().then((body) => { noteId ??= noteIdOf(body); }).catch(() => {});
  };
  page.on("response", onResponse);
  try {
    const before = page.url();
    const { x, y } = publishButtonPoint(box);
    await page.mouse.click(x, y);
    const left = await page.waitForURL((url) => url.toString() !== before, { timeout: 60_000 }).then(() => true).catch(() => false);
    if (!left) throw new Error(`点了发布 60 秒没有跳走${await pageMessage(page)}`);
    await page.waitForTimeout(1_000);
    log.info("XhsPublish", `发布成功 ${noteId ?? "（没读到笔记 id）"} → ${page.url()}`);
    return noteId;
  } finally {
    page.off("response", onResponse);
  }
}

/** 页面上的提示 / 弹框文字，给报错用 */
async function pageMessage(page: Page): Promise<string> {
  const texts = await page.locator(".d-toast, [class*=toast], .d-modal:visible, [class*=error-text]").allInnerTexts().catch(() => []);
  const text = texts.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ");
  return text ? `；页面上：${text.slice(0, 200)}` : "";
}
