import { existsSync, statSync } from "node:fs";
import { extname } from "node:path";
import type { Page, Response } from "playwright-core";
import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { log } from "../../log";
import { PlatformError, str } from "../common";
import { connectToApp, pageByTargetId, PublishStepError } from "../douyin/publish";
import { watchUrl } from "./client";

/// YouTube 发视频：在账号的后台页里按 YouTube Studio 网页操作，不显示窗口。
/// studio.youtube.com/channel/<频道>/videos/upload?d=ud 直接弹出上传框 → 选文件 → 标题 / 说明 → （缩略图）→
/// 「不是面向儿童的内容」→（展开「显示更多」填标签）→ 连点「下一步」到「公开范围」→ 选可见性 → 等文件传完 → 「发布 / 保存」。
/// 选择器只用 Studio 自定义元素和 id / name，不依赖界面语言（Studio 改版时先看这里）：
///   文件 ytcp-uploads-file-picker input[type=file]；标题 #title-textarea #textbox；说明 #description-textarea #textbox；
///   缩略图 ytcp-thumbnails-compact-editor-uploader / ytcp-thumbnail-uploader 里的 input[type=file]；
///   儿童 tp-yt-paper-radio-button[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]；显示更多 ytcp-video-metadata-editor #toggle-button；
///   标签 #tags-container input#text-input；下一步 #next-button；可见性 #privacy-radios tp-yt-paper-radio-button[name=PUBLIC|UNLISTED|PRIVATE]；
///   发布 #done-button；发布后 ytcp-video-share-dialog（已发布）或 ytcp-uploads-still-processing-dialog（还在处理）。
/// 视频 id 取 upload/createvideo 的响应，取不到再读上传框里的 youtu.be 链接；
/// 文件传完以 upload.youtube.com 带 x-goog-upload-command: …finalize 的响应为准（没传完就离开页面，上传会中断）。

const STUDIO = "https://studio.youtube.com";
/// 大文件上传，最多等这么久
const UPLOAD_LIMIT_MS = 60 * 60_000;

export const TITLE_MAX = 100;
export const DESC_MAX = 5000;
/** 标签合计（含逗号、带空格的标签算上两个引号）不能超过 500 字 */
export const TAGS_TOTAL_MAX = 500;
export const COVER_MAX_BYTES = 2 * 1024 * 1024;
const COVER_TYPES = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp"]);

export type Visibility = "public" | "unlisted" | "private";
export const VISIBILITIES: Visibility[] = ["public", "unlisted", "private"];

export interface YoutubeDraft {
  video: string;
  title: string;
  desc: string;
  tags: string[];
  visibility: Visibility;
  /** 本机缩略图；频道没开通自定义缩略图时跳过 */
  cover: string | null;
  dryRun: boolean;
}

export interface YoutubePublishResult {
  dryRun?: boolean;
  videoId: string | null;
  url: string | null;
  visibility: Visibility;
  /** 缩略图有没有设上：没传 cover 为 null */
  coverSet: boolean | null;
  /** 发布后 Studio 显示的状态：published 已发布 / processing 还在处理（处理完自动按可见性生效） */
  state?: "published" | "processing";
}

/** YouTube 算标签长度的方式：每个标签的字数，带空格的加两个引号，标签之间的逗号也算 */
export function tagsLength(tags: string[]): number {
  if (tags.length === 0) return 0;
  return tags.reduce((sum, tag) => sum + [...tag].length + (/\s/.test(tag) ? 2 : 0), 0) + tags.length - 1;
}

/** 发布前的本地校验：标题、说明、标签、缩略图；返回规整后的标签 */
export function checkDraft(draft: Pick<YoutubeDraft, "title" | "desc" | "tags" | "cover">): string[] {
  const title = draft.title.trim();
  if (!title) throw PlatformError.failed("标题不能为空");
  if ([...title].length > TITLE_MAX) throw PlatformError.failed(`标题不能超过 ${TITLE_MAX} 个字`);
  if (/[<>]/.test(title)) throw PlatformError.failed("标题里不能有 < 或 >");
  if ([...draft.desc].length > DESC_MAX) throw PlatformError.failed(`说明不能超过 ${DESC_MAX} 个字`);
  if (/[<>]/.test(draft.desc)) throw PlatformError.failed("说明里不能有 < 或 >");
  const tags = [...new Set(draft.tags.map((tag) => tag.trim().replace(/^#/, "").trim()).filter(Boolean))];
  if (tags.some((tag) => /[,，<>]/.test(tag))) throw PlatformError.failed("标签里不能有逗号、< 或 >");
  if (tagsLength(tags) > TAGS_TOTAL_MAX) throw PlatformError.failed(`标签合计不能超过 ${TAGS_TOTAL_MAX} 个字（含逗号）`);
  if (draft.cover) {
    if (!COVER_TYPES.has(extname(draft.cover).toLowerCase())) throw PlatformError.failed("缩略图只支持 jpg / png / gif / bmp");
    if (existsSync(draft.cover) && statSync(draft.cover).size > COVER_MAX_BYTES) throw PlatformError.failed("缩略图不能超过 2 MB");
  }
  return tags;
}

/** 从 youtu.be / watch?v= / shorts 链接里取视频 id */
export function videoIdFromUrl(url: string | null | undefined): string | null {
  const match = url?.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/video\/)([\w-]{11})/);
  return match?.[1] ?? null;
}

/** 在账号的后台页上跑一段 Playwright */
function onWorkerPage<T>(account: Account, body: (page: Page) => Promise<T>): Promise<T> {
  return ports().page.withWorker(account, async () => {
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    try {
      return await body(await pageByTargetId(browser, targetId));
    } finally {
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
  });
}

export async function publish(account: Account, draft: YoutubeDraft): Promise<YoutubePublishResult> {
  if (!existsSync(draft.video)) throw PlatformError.failed(`找不到文件：${draft.video}`);
  if (!statSync(draft.video).size) throw PlatformError.failed("视频文件是空的");
  if (draft.cover && !existsSync(draft.cover)) throw PlatformError.failed(`找不到文件：${draft.cover}`);
  const tags = checkDraft(draft);
  if (draft.dryRun) return { dryRun: true, videoId: null, url: null, visibility: draft.visibility, coverSet: null };
  return onWorkerPage(account, (page) => run(page, account.uid, { ...draft, title: draft.title.trim(), tags }));
}

const isFinalize = (response: Response) => {
  const request = response.request();
  return new URL(response.url()).hostname === "upload.youtube.com"
    && (request.headers()["x-goog-upload-command"] ?? "").includes("finalize");
};

async function run(page: Page, channelId: string, draft: YoutubeDraft): Promise<YoutubePublishResult> {
  let step = "打开 Studio 上传框";
  let videoId: string | null = null;
  const onResponse = (response: Response) => {
    if (!response.url().includes("/youtubei/v1/upload/createvideo")) return;
    response.json().then((body: Record<string, any>) => { videoId ??= str(body.videoId); }).catch(() => {});
  };
  page.on("response", onResponse);
  try {
    await page.goto(`${STUDIO}/channel/${channelId}/videos/upload?d=ud`, { waitUntil: "domcontentloaded" });
    const fileInput = page.locator('ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"]').first();
    await ensureLoggedIn(page, fileInput);

    step = "选择视频文件";
    const uploaded = page.waitForResponse(isFinalize, { timeout: UPLOAD_LIMIT_MS });
    uploaded.catch(() => {});
    await fileInput.setInputFiles(draft.video);
    const title = page.locator("#title-textarea #textbox").first();
    await title.waitFor({ timeout: 60_000 }).catch(async () => {
      throw new Error(`选了文件 60 秒没出现详情表单${await dialogText(page)}`);
    });

    step = "填标题";
    await replaceText(page, title, draft.title);

    if (draft.desc) {
      step = "填说明";
      await replaceText(page, page.locator("#description-textarea #textbox").first(), draft.desc);
    }

    let coverSet: boolean | null = null;
    if (draft.cover) {
      step = "设缩略图";
      coverSet = await setCover(page, draft.cover);
    }

    step = "选「不是面向儿童的内容」";
    const notForKids = page.locator('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').first();
    await notForKids.scrollIntoViewIfNeeded();
    await notForKids.click();
    await expectChecked(notForKids, "不是面向儿童的内容");

    if (draft.tags.length) {
      step = "展开「显示更多」";
      const tagInput = page.locator("#tags-container input#text-input, ytcp-form-input-container#tags-container input").first();
      if (!(await tagInput.isVisible().catch(() => false))) {
        await page.locator("ytcp-video-metadata-editor #toggle-button, ytcp-uploads-details #toggle-button").first().click();
      }
      step = "填标签";
      await tagInput.scrollIntoViewIfNeeded();
      for (const tag of draft.tags) {
        await tagInput.fill(tag);
        await tagInput.press("Enter");
      }
    }

    step = "下一步到「公开范围」";
    const radio = page.locator(`#privacy-radios tp-yt-paper-radio-button[name="${draft.visibility.toUpperCase()}"]`).first();
    for (let i = 0; i < 6 && !(await radio.isVisible().catch(() => false)); i++) {
      await page.locator("#next-button").first().click();
      await page.waitForTimeout(1_500);
    }

    step = "选公开范围";
    await radio.click();
    await expectChecked(radio, draft.visibility);

    step = "等视频上传完";
    const finalized = await uploaded;
    if (!finalized.ok()) throw new Error(`上传结束时返回 HTTP ${finalized.status()}`);
    videoId ??= videoIdFromUrl(await page.locator("ytcp-video-info a, .video-url-fadeable a").first().getAttribute("href", { timeout: 10_000 }).catch(() => null));

    step = "发布";
    await page.locator("#done-button").first().click();
    const state = await afterDone(page);
    if (!videoId) throw new Error("发布了但没读到视频 id，请到 Studio 的「内容」里查看");
    log.info("YoutubePublish", `发布成功 ${videoId}（${draft.visibility}，${state}）`);
    await page.locator("ytcp-video-share-dialog #close-button, ytcp-uploads-still-processing-dialog #close-button").first().click({ timeout: 5_000 }).catch(() => {});
    return { videoId, url: watchUrl(videoId), visibility: draft.visibility, coverSet, state };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    const message = (error as Error).message.split("\n")[0];
    log.error("YoutubePublish", `${step} 失败：${message}`);
    // 选了文件之后视频就已经在频道里了（草稿 / 私享），告诉调用方去哪找
    throw new PublishStepError(step, videoId ? `${message}（已上传的视频 ${videoId} 留在 Studio 的「内容」里）` : message);
  } finally {
    page.off("response", onResponse);
  }
}

/** 点了发布之后：出现「已发布」或「还在处理」对话框算成功；上传框里报错就把错报出来 */
async function afterDone(page: Page): Promise<"published" | "processing"> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await page.locator("ytcp-video-share-dialog").filter({ visible: true }).count().catch(() => 0)) return "published";
    if (await page.locator("ytcp-uploads-still-processing-dialog").filter({ visible: true }).count().catch(() => 0)) return "processing";
    // 发布成功后上传框会关掉；关了又没弹出上面两个框，也当成已提交
    if (!(await page.locator("ytcp-uploads-dialog").filter({ visible: true }).count().catch(() => 0))) return "published";
    await page.waitForTimeout(1_000);
  }
  throw new Error(`点了发布 2 分钟没有结果${await dialogText(page)}`);
}

/** contenteditable 输入框：全选删掉 Studio 预填的文件名，再插入文字 */
async function replaceText(page: Page, box: ReturnType<Page["locator"]>, text: string) {
  await box.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText(text);
  const shown = ((await box.innerText().catch(() => "")) ?? "").trim();
  if (shown !== text.trim()) throw new Error(`输入框里是「${shown.slice(0, 40)}」，不是要填的内容`);
}

async function expectChecked(radio: ReturnType<Page["locator"]>, label: string) {
  const checked = await radio.getAttribute("aria-checked").catch(() => null);
  if (checked !== "true" && (await radio.getAttribute("checked").catch(() => null)) === null) throw new Error(`「${label}」没有选上`);
}

/** 缩略图：频道没开通自定义缩略图（按钮灰着 / 没有上传控件）就跳过，返回 false */
async function setCover(page: Page, cover: string): Promise<boolean> {
  const uploader = page.locator("ytcp-thumbnails-compact-editor-uploader, ytcp-thumbnail-uploader").first();
  if (!(await uploader.count().catch(() => 0))) return false;
  const disabled = await uploader.locator("[disabled], [aria-disabled='true']").count().catch(() => 0);
  const input = uploader.locator('input[type="file"]').first();
  if (disabled || !(await input.count().catch(() => 0))) {
    log.info("YoutubePublish", "频道不能自定义缩略图，跳过");
    return false;
  }
  await input.setInputFiles(cover);
  return true;
}

/** 上传框 / 弹框里现在显示的文字，给报错用 */
async function dialogText(page: Page): Promise<string> {
  const texts = await page.locator("ytcp-uploads-dialog .error-area, tp-yt-paper-dialog:visible #dialog-content-text, ytcp-dialog:visible")
    .allInnerTexts().catch(() => []);
  const text = texts.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ");
  return text ? `；页面上：${text.slice(0, 200)}` : "";
}

/** 等上传控件出现，或跳去 Google 登录，先到为准 */
async function ensureLoggedIn(page: Page, ready: ReturnType<Page["locator"]>) {
  const first = await ready.waitFor({ state: "attached", timeout: 45_000 }).then(() => "ready").catch(() => "timeout");
  if (new URL(page.url()).hostname === "accounts.google.com") throw PlatformError.loginRequired();
  if (first === "timeout") throw PlatformError.failed(`Studio 上传框 45 秒内没有出来${await dialogText(page)}`);
}
