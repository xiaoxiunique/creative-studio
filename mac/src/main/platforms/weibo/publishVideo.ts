import { existsSync } from "node:fs";
import { extname } from "node:path";
import type { Page } from "playwright-core";
import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import { log } from "../../log";
import { PlatformError, sleep } from "../common";
import { connectToApp, pageByTargetId, PublishStepError } from "../douyin/publish";
import { fetchPosts } from "./client";

/// 微博发视频 / 发图：在账号的后台页里按 weibo.com 首页的发博框操作，不自己调上传接口。
/// 选文件（发博框里唯一的 input[type=file]，图片视频共用，可多选）→ 等传完 → 写正文 →
/// 可见范围（发博框底部「公开」，点开选「仅自己可见」）→「发送」，以 /ajax/statuses/update 的响应为准。
/// 视频传完看 fileplatform/check.json 的 action=finish；图片每张一个 picupload.weibo.com/interface/upload.php，回 ret + pid。
/// 分辨率低时会弹「知道了，继续发布」，点掉。发完的响应里不一定有 id：没有就到自己的列表里按正文找。

const HOME = "https://weibo.com/";
/// 大文件上传，最多等这么久
const UPLOAD_LIMIT_MS = 60 * 60_000;
export const TEXT_MAX = 2000;
/// 普通号一条最多 9 张图
export const IMAGES_MAX = 9;
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".heic", ".heif", ".webp"]);

export interface WeiboVideoDraft {
  text: string;
  video: string;
  isPrivate: boolean;
  dryRun: boolean;
}

export interface WeiboVideoResult {
  mid: string | null;
  url: string | null;
  private: boolean;
  dryRun?: boolean;
}

export interface WeiboImagesDraft {
  text: string;
  images: string[];
  isPrivate: boolean;
  dryRun: boolean;
}

function checkText(text: string): void {
  const length = [...text.trim()].length;
  if (length < 1) throw PlatformError.failed("正文不能为空");
  if (length > TEXT_MAX) throw PlatformError.failed(`正文不能超过 ${TEXT_MAX} 字（现在是 ${length} 字）`);
}

export function checkVideoDraft(draft: WeiboVideoDraft): void {
  checkText(draft.text);
  if (!existsSync(draft.video)) throw PlatformError.failed(`找不到视频：${draft.video}`);
}

export function checkImagesDraft(draft: WeiboImagesDraft): void {
  checkText(draft.text);
  if (draft.images.length < 1) throw PlatformError.failed("至少一张图片");
  if (draft.images.length > IMAGES_MAX) throw PlatformError.failed(`一条微博最多 ${IMAGES_MAX} 张图（现在是 ${draft.images.length} 张）`);
  for (const image of draft.images) {
    if (!IMAGE_EXT.has(extname(image).toLowerCase())) throw PlatformError.failed(`不是图片：${image}`);
    if (!existsSync(image)) throw PlatformError.failed(`找不到图片：${image}`);
  }
}

/** picupload 的回包：传成了就是这张图的 pid */
export function uploadedPid(body: Record<string, any>): string | null {
  return body?.ret === true && typeof body.pic?.pid === "string" ? body.pic.pid : null;
}

export function publishVideo(account: Account, draft: WeiboVideoDraft): Promise<WeiboVideoResult> {
  checkVideoDraft(draft);
  if (draft.dryRun) return Promise.resolve({ mid: null, url: null, private: draft.isPrivate, dryRun: true });
  return compose(account, draft.text.trim(), draft.isPrivate, "上传视频", async (page, input) => {
    const uploaded = page.waitForResponse(
      (r) => r.url().includes("/2/fileplatform/check.json") && (r.request().postData() ?? "").includes("action=finish"),
      { timeout: UPLOAD_LIMIT_MS },
    );
    await input.setInputFiles(draft.video);
    const finished = await (await uploaded).json().catch(() => ({} as Record<string, any>));
    if (finished.result !== true) throw new Error(`上传没有完成：${JSON.stringify(finished).slice(0, 160)}`);
  });
}

/** 带图的微博：图一次全选进发博框，每张都传成了才写正文、发送 */
export function publishImages(account: Account, draft: WeiboImagesDraft): Promise<WeiboVideoResult & { images: number }> {
  checkImagesDraft(draft);
  const images = draft.images.length;
  if (draft.dryRun) return Promise.resolve({ mid: null, url: null, private: draft.isPrivate, dryRun: true, images });
  return compose(account, draft.text.trim(), draft.isPrivate, "上传图片", async (page, input) => {
    const pids: string[] = [];
    let failed: string | null = null;
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`图片没传完：${pids.length}/${images}`)), 5 * 60_000);
      const onResponse = async (r: import("playwright-core").Response) => {
        if (!r.url().includes("picupload.weibo.com/interface/upload.php")) return;
        const body = await r.json().catch(() => ({} as Record<string, any>));
        const pid = uploadedPid(body);
        if (pid) pids.push(pid);
        else failed = JSON.stringify(body).slice(0, 160);
        if (failed || pids.length >= images) {
          clearTimeout(timer);
          page.off("response", onResponse);
          if (failed) reject(new Error(`有一张图没传上：${failed}`));
          else resolve();
        }
      };
      page.on("response", onResponse);
    });
    await input.setInputFiles(draft.images);
    await done;
  }).then((result) => ({ ...result, images }));
}

type Upload = (page: Page, input: ReturnType<Page["locator"]>) => Promise<void>;

function compose(account: Account, text: string, isPrivate: boolean, uploadStep: string, upload: Upload): Promise<WeiboVideoResult> {
  return ports().page.withWorker(account, async () => {
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    let mid: string | null;
    try {
      mid = await run(await pageByTargetId(browser, targetId), text, isPrivate, uploadStep, upload);
    } finally {
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
    const found = mid ? { mid, url: `https://weibo.com/detail/${mid}` } : await findPosted(account, text);
    return { ...found, private: isPrivate };
  });
}

/** 发出去的那条的 mid（响应里有的话） */
async function run(page: Page, text: string, isPrivate: boolean, uploadStep: string, upload: Upload): Promise<string | null> {
  let step = "打开微博首页";
  try {
    await page.goto(HOME, { waitUntil: "domcontentloaded" });
    if (/passport|login/.test(page.url())) throw PlatformError.loginRequired();
    const box = page.locator("textarea").first();
    await box.waitFor({ timeout: 30_000 });

    step = uploadStep;
    await upload(page, page.locator("input[type=file]").first());

    step = "写正文";
    await box.fill(text);

    if (isPrivate) {
      step = "设成仅自己可见";
      await page.getByText("公开", { exact: true }).first().click();
      await page.getByText("仅自己可见", { exact: true }).last().click();
      await page.getByText("仅自己可见", { exact: true }).first().waitFor({ timeout: 5_000 });
    }

    step = "发送";
    const updated = page.waitForResponse((r) => r.url().includes("/ajax/statuses/update"), { timeout: 60_000 });
    await page.getByRole("button", { name: "发送", exact: true }).first().click();
    // 分辨率低时先弹提示，点「继续发布」才真的发
    const onward = page.getByText("继续发布").first();
    if (await onward.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await onward.click();
    const body = await (await updated).json().catch(() => ({} as Record<string, any>));
    if (body.ok !== 1) throw new Error(`发送没成：${body.msg ?? JSON.stringify(body).slice(0, 160)}`);
    log.info("WeiboPublish", `${uploadStep === "上传视频" ? "视频" : "带图"}微博已发出`);
    const mid = body.data?.idstr ?? body.data?.id;
    return mid ? String(mid) : null;
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    log.error("WeiboPublish", `${step} 失败：${(error as Error).message}`);
    throw new PublishStepError(step, (error as Error).message.split("\n")[0]);
  }
}

/** 发出的视频微博在自己列表里的样子：正文开头对得上的那条 */
async function findPosted(account: Account, text: string): Promise<{ mid: string | null; url: string | null }> {
  const head = text.slice(0, 20);
  for (let i = 0; i < 6; i++) {
    const page = await fetchPosts(account, null).catch(() => null);
    const post = page?.posts.find((p) => (p.text ?? "").startsWith(head));
    if (post) return { mid: post.id, url: post.url };
    await sleep(5_000);
  }
  return { mid: null, url: null };
}
