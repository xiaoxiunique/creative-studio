import { existsSync } from "node:fs";
import type { Page } from "playwright-core";
import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { log } from "../../log";
import { PlatformError } from "../common";
import { connectToApp, pageByTargetId, PublishStepError } from "../douyin/publish";

/// 今日头条发视频（西瓜视频的上传页，发出来在头条和西瓜都能看）：在账号的后台页里按网页操作。
/// mp.toutiao.com/profile_v4/xigua/upload-video → 选文件（input[type=file]）→ 等「上传成功」→ 关掉「我知道了」→
/// 标题 input.xigua-input（≤30 字，上传后默认是文件名）→ 作品声明（可选，label 文字）→「发布」。
/// 封面不传时头条从视频里取一帧（同抖音）。头条视频没有「仅自己可见」，发出去就是公开的，要过审核（约 1 小时）。

const UPLOAD_URL = "https://mp.toutiao.com/profile_v4/xigua/upload-video";
/// 大文件上传，最多等这么久
const UPLOAD_LIMIT_MS = 60 * 60_000;
export const VIDEO_TITLE_MAX = 30;

/** 作品声明可选项（页面上的 label 文字） */
export const DECLARATIONS: Record<string, string> = {
  external: "取自站外",
  self: "自行拍摄",
  ai: "AI生成",
  fiction: "虚构演绎，故事经历",
};

export interface ToutiaoVideoDraft {
  title: string;
  video: string;
  /** DECLARATIONS 的键；不传不声明 */
  declare: string | null;
  dryRun: boolean;
}

export function checkVideoDraft(draft: ToutiaoVideoDraft): void {
  const length = [...draft.title.trim()].length;
  if (length < 1 || length > VIDEO_TITLE_MAX) throw PlatformError.failed(`头条视频标题要 1–${VIDEO_TITLE_MAX} 字（现在是 ${length} 字）`);
  if (!existsSync(draft.video)) throw PlatformError.failed(`找不到视频：${draft.video}`);
  if (draft.declare && !DECLARATIONS[draft.declare]) throw PlatformError.failed(`declare 只能是 ${Object.keys(DECLARATIONS).join(" / ")}`);
}

export function publishVideo(account: Account, draft: ToutiaoVideoDraft): Promise<{ published: boolean; dryRun?: boolean }> {
  checkVideoDraft(draft);
  if (draft.dryRun) return Promise.resolve({ published: false, dryRun: true });
  return ports().page.withWorker(account, async () => {
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    try {
      await run(await pageByTargetId(browser, targetId), { ...draft, title: draft.title.trim() });
      return { published: true };
    } finally {
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
  });
}

async function dismissTips(page: Page) {
  for (let i = 0; i < 4; i++) {
    const tip = page.getByRole("button", { name: "我知道了" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click().catch(() => {});
  }
}

async function run(page: Page, draft: ToutiaoVideoDraft): Promise<void> {
  let step = "打开上传页";
  try {
    await page.goto(UPLOAD_URL, { waitUntil: "domcontentloaded" });
    if (/auth\/page\/login|sso\.toutiao\.com/.test(page.url())) throw PlatformError.loginRequired();
    const input = page.locator("input[type=file]").first();
    await input.waitFor({ state: "attached", timeout: 30_000 });

    step = "上传视频";
    await input.setInputFiles(draft.video);
    await page.getByText("上传成功").first().waitFor({ timeout: UPLOAD_LIMIT_MS });
    await dismissTips(page);

    step = "写标题";
    const title = page.locator("input.xigua-input").first();
    await title.fill(draft.title);

    if (draft.declare) {
      step = "作品声明";
      await page.locator("label", { hasText: DECLARATIONS[draft.declare] }).first().click();
    }

    step = "发布";
    await dismissTips(page);
    await page.getByRole("button", { name: "发布", exact: true }).first().click();
    // 发出去后页面会离开上传页（到作品管理），或者弹「发布成功」
    const left = page.waitForURL((url) => !url.toString().includes("/xigua/upload-video"), { timeout: 60_000 }).then(() => true, () => false);
    const toast = page.getByText("发布成功").first().waitFor({ timeout: 60_000 }).then(() => true, () => false);
    if (!(await Promise.race([left, toast]))) {
      const tips = await page.locator(".byte-message, .byte-form-item-message, [class*=error]").allInnerTexts().catch(() => []);
      throw new Error(`点了发布 60 秒没有发出去${tips.length ? `；页面上：${tips.join(" | ").slice(0, 120)}` : ""}`);
    }
    log.info("ToutiaoPublish", "头条视频已发出");
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    log.error("ToutiaoPublish", `${step} 失败：${(error as Error).message}`);
    throw new PublishStepError(step, (error as Error).message.split("\n")[0]);
  }
}
