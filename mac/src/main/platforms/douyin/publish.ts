import { existsSync } from "node:fs";
import { chromium, type Browser, type Locator, type Page, type Response } from "playwright-core";
import type { Account } from "@shared/types";
import { loadSettings } from "../../settings";
import { ports } from "../../../ports";
import { log } from "../../log";
import { askSmsCode, maskPhone, type SmsCode } from "../../smsRelay";
import { PlatformError } from "../common";
import { installHook } from "./adapter";

/// 抖音发布：在账号的后台页里按创作者中心网页操作（上传图片或视频、填标题文案、选可见范围、点发布），
/// 以 create_v2 的响应（status_code 0 + item_id）为准。Playwright 连本 App 的调试端口，按 targetId 找到后台页。
/// 不走接口自签：接口发布会让登录态作废（见 Swift 版 docs/mac.md「抖音发布」）。

export type Visibility = "private" | "friends" | "public";
const VISIBILITY_LABEL: Record<Visibility, string> = { private: "仅自己可见", friends: "好友可见", public: "公开" };

export interface DouyinDraft {
  images: string[];
  /// 有就发视频（images 不用）
  video: string | null;
  title: string | null;
  desc: string | null;
  visibility: Visibility;
  dryRun: boolean;
}

export class PublishStepError extends PlatformError {
  readonly step: string;
  constructor(step: string, message: string) {
    super("failed", `浏览器发布在「${step}」这一步失败：${message}`);
    this.step = step;
  }
}

/**
 * 连上本机内嵌浏览器的 CDP。`isLocal`：浏览器就在本机，上传文件时 Playwright 直接把路径交给它；
 * 不说的话它当浏览器在别处，要把文件整个传过去，超过 50MB 就报「Cannot transfer files larger than 50Mb」（视频号 / 抖音的大视频）。
 */
export async function connectToApp(): Promise<Browser> {
  return chromium.connectOverCDP(`http://127.0.0.1:${loadSettings().cdpPort}`, { isLocal: true });
}

export async function pageByTargetId(browser: Browser, targetId: string): Promise<Page> {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      const cdp = await context.newCDPSession(page);
      const { targetInfo } = await cdp.send("Target.getTargetInfo");
      await cdp.detach();
      if (targetInfo.targetId === targetId) return page;
    }
  }
  throw PlatformError.failed("没找到账号的后台页（调试端口里没有这个页面）");
}

export function publish(account: Account, draft: DouyinDraft): Promise<{ itemId?: string; dryRun?: boolean; visibility: string }> {
  const files = draft.video ? [draft.video] : draft.images;
  for (const file of files) if (!existsSync(file)) throw PlatformError.failed(`找不到文件：${file}`);
  if (files.length === 0) throw PlatformError.failed("需要至少一张图片或一个视频");
  return ports().page.withWorker(account, async page => {
    await installHook(page);
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    try {
      const page = await pageByTargetId(browser, targetId);
      const ask = () => askToVerify(account, page);
      return await (draft.video ? runVideo(page, draft, draft.video, ask) : run(page, draft, ask));
    } finally {
      ports().page.showWorker(account.id, false);
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
  });
}

async function run(page: Page, draft: DouyinDraft, ask: () => Promise<SmsCode | null>) {
  const visibility = VISIBILITY_LABEL[draft.visibility];
  let step = "打开发布页";
  try {
    await page.goto("https://creator.douyin.com/creator-micro/content/upload?default-tab=3", { waitUntil: "domcontentloaded" });
    const fileInput = page.locator('input[type="file"]').first();
    await ensureLoggedIn(page, fileInput);

    step = "上传图片";
    await fileInput.setInputFiles(draft.images);
    await page.waitForURL(/\/content\/post\/image/, { timeout: 30_000 });
    await page.getByText(`已添加${draft.images.length}张图片`).waitFor({ timeout: 60_000 });

    step = "填标题";
    if (draft.title) await page.getByPlaceholder("添加作品标题").fill(draft.title);

    step = "填文案";
    if (draft.desc) {
      // 描述框是富文本编辑器，填值不生效，要聚焦后逐字输入
      const editor = page.locator('[contenteditable="true"]').first();
      await editor.click();
      await page.keyboard.type(draft.desc, { delay: 20 });
      await page.getByText(`${[...draft.desc].length} / 1000`).waitFor({ timeout: 10_000 });
    }

    step = "选可见范围";
    const option = page.getByRole("checkbox", { name: visibility, exact: true });
    await option.click();
    if (!(await option.isChecked())) throw new Error(`「${visibility}」没有选上`);

    // 发文助手检测中也能发，但等它跑完更接近手动操作
    await page.getByText(/检测中\d+%/).waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
    if (draft.dryRun) return { dryRun: true, visibility };

    step = "提交";
    return { itemId: await submit(page, ask), visibility };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    log.error("DouyinPublish", `${step} 失败：${(error as Error).message}`);
    throw new PublishStepError(step, (error as Error).message.split("\n")[0]);
  }
}

/// 视频：上传页默认就是视频，传完跳到 /content/post/video。封面不另设，抖音默认取第一帧
async function runVideo(page: Page, draft: DouyinDraft, video: string, ask: () => Promise<SmsCode | null>) {
  const visibility = VISIBILITY_LABEL[draft.visibility];
  let step = "打开发布页";
  try {
    await page.goto("https://creator.douyin.com/creator-micro/content/upload", { waitUntil: "domcontentloaded" });
    const fileInput = page.locator('input[type="file"]').first();
    await ensureLoggedIn(page, fileInput);

    step = "上传视频";
    await fileInput.setInputFiles(video);
    await page.waitForURL(/\/content\/post\/video/, { timeout: 60_000 });

    step = "填标题";
    if (draft.title) await page.getByPlaceholder("填写作品标题，为作品获得更多流量").fill(draft.title);

    step = "填文案";
    if (draft.desc) {
      const editor = page.locator('[contenteditable="true"]').first();
      await editor.click();
      await page.keyboard.type(draft.desc, { delay: 20 });
      await page.getByText(`${[...draft.desc].length} / 1000`).waitFor({ timeout: 10_000 });
    }

    step = "选可见范围";
    const option = page.getByRole("checkbox", { name: visibility, exact: true });
    await option.click();
    if (!(await option.isChecked())) throw new Error(`「${visibility}」没有选上`);

    // 「发布」一直是亮的，传没传完看上传卡片：传的时候写着「上传过程中请不要删除/移动文件 NN%」，传完换成「重新上传」
    step = "等视频上传完";
    // 1 GB 多的长视频按 1 MB/s 左右传要 20 分钟上下；和 YouTube、小红书一样等 60 分钟（amux 那边一次调用给 65 分钟）
    await page.getByText("上传过程中请不要删除").first().waitFor({ state: "detached", timeout: 60 * 60_000 });
    await page.getByText("重新上传", { exact: true }).first().waitFor({ timeout: 60_000 });
    // 发文助手检测中也能发（一分多钟），等一会儿更接近手动操作
    await page.getByText(/检测中\d+%/).first().waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
    if (draft.dryRun) return { dryRun: true, visibility };

    step = "提交";
    return { itemId: await submit(page, ask), visibility };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    log.error("DouyinPublish", `${step} 失败：${(error as Error).message}`);
    throw new PublishStepError(step, (error as Error).message.split("\n")[0]);
  }
}

/** 点「发布」，以 create_v2 的响应为准，返回作品 id */
/// 点了发布，抖音有时要短信验证「确认是本人操作」：弹出验证码窗口，create_v2 返回的不是发布结果。
/// 这时把发布页亮出来、发通知，等用户自己输验证码，最多等这么久
const VERIFY_LIMIT_MS = 10 * 60_000;

/** 从验证弹窗里读出打过码的手机号（找不到就用账号存的登录手机号） */
export function extractMaskedPhone(text: string, fallback?: string | null): string {
  const m = text.match(/1\d{2}\*{4}\d{4}/);
  if (m) return m[0];
  return fallback ? maskPhone(fallback) : "";
}

/** 验证弹窗里能点「获取验证码」就先点一下，返回是否点到了 */
async function triggerSmsSend(page: Page): Promise<boolean> {
  const btn = page.getByText(/获取验证码|发送验证码|重新发送/).first();
  if (!(await btn.isVisible().catch(() => false))) return false;
  return btn.click({ timeout: 3_000 }).then(() => true, () => false);
}

/** 把手机 App 填回来的验证码填进抖音验证弹窗并提交 */
async function fillVerifyCode(page: Page, code: string): Promise<void> {
  const clean = code.trim();
  if (!clean) return;
  const input = page.locator('input[placeholder*="验证码"], input[type="tel"], input[inputmode="numeric"]').first();
  if (!(await input.isVisible().catch(() => false))) {
    log.info("DouyinPublish", "收到手机验证码，但未在弹窗找到输入框，请直接在电脑页输入");
    return;
  }
  await input.click().catch(() => {});
  await input.fill("").catch(() => {});
  await input.pressSequentially(clean, { delay: 60 });
  const confirm = page.getByRole("button", { name: /^(验证|确定|确认|提交)$/ }).first();
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.click().catch(() => {});
  }
  log.info("DouyinPublish", "已把手机回传的验证码填入抖音验证弹窗");
}

/** 把账号的后台页亮出来，发桌面通知，并立刻通过 amux 短信中转推送到手机 App */
async function askToVerify(account: Account, page: Page): Promise<SmsCode | null> {
  ports().page.showWorker(account.id, true);
  log.info("DouyinPublish", "抖音要求短信验证，已打开发布页并立即通知手机");
  ports().system.notify(`抖音 · ${account.nickname}`, "发布要短信验证（确认本人操作），请在手机 App 或弹出的页面里输入验证码");

  // 弹窗出现时先尝试点一次「获取验证码」并提取页面里的手机号，再立刻推送给手机
  const sent = await triggerSmsSend(page).catch(() => false);
  const pageText = await page.locator("body").innerText().catch(() => "");
  const phone = extractMaskedPhone(pageText, account.extra?.loginPhone);
  try {
    return await askSmsCode({
      title: `抖音 · ${account.nickname}`,
      purpose: "发布验证",
      phone,
      sent,
    });
  } catch (error) {
    log.error("DouyinPublish", `短信中转推送手机失败（仍可在电脑页输入）：${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

export interface VerifySmsHandle {
  wait(limitMs?: number): Promise<string>;
  cancel(): Promise<void>;
}

/**
 * 并发启动手机短信中转回填：手机一填码就调用 onCode 自动填入；
 * 无论电脑端完成还是超时退出，调用返回对象的 stop() 都会及时撤掉未答复的手机单。
 */
export function startSmsRelayBridge(
  sms: VerifySmsHandle | null,
  limitMs: number,
  onCode: (code: string) => Promise<void>,
): { stop: () => Promise<void> } {
  if (!sms) return { stop: async () => {} };
  let answered = false;
  let stopped = false;
  void sms.wait(limitMs).then(
    async (code) => {
      answered = true;
      if (stopped) return;
      await onCode(code).catch((err) => {
        log.error("DouyinPublish", `填入手机验证码失败：${err instanceof Error ? err.message : String(err)}`);
      });
    },
    (err) => {
      if (!stopped) {
        log.info("DouyinPublish", `手机短信中转结束（仍等待网页完成）：${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );
  return {
    stop: async () => {
      stopped = true;
      if (!answered) await sms.cancel().catch(() => {});
    },
  };
}

async function submit(page: Page, ask: () => Promise<SmsCode | null>): Promise<string> {
  const isCreate = (r: Response) => r.url().includes("/web/api/media/aweme/create_v2/") && r.request().method() === "POST";
  const publishButton = page.getByRole("button", { name: "发布", exact: true });
  const verify = page.getByText("接收短信验证码").first();
  const created = page.waitForResponse(isCreate, { timeout: 60_000 });
  await publishButton.click();
  let response = await created;
  let body = await response.json().catch(() => ({} as Record<string, any>));
  if (body.status_code !== 0 && await verify.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    const sms = await ask();
    const bridge = startSmsRelayBridge(sms, VERIFY_LIMIT_MS, (code) => fillVerifyCode(page, code));
    try {
      [response, body] = await afterVerify(page, isCreate, publishButton, verify);
    } finally {
      await bridge.stop();
    }
  }
  if (response.status() !== 200 || body.status_code !== 0) {
    throw new Error(`发布接口返回 HTTP ${response.status()}，status_code ${body.status_code ?? "无"} ${body.status_msg ?? ""}`.trim());
  }
  await page.waitForURL(/\/content\/manage/, { timeout: 30_000 }).catch(() => {});
  log.info("DouyinPublish", `发布成功 ${body.item_id}`);
  return String(body.item_id);
}

/** 等用户输完验证码：网页自己再发 create_v2 就用它；验证窗口关了 15 秒还没动静，再点一次发布 */
async function afterVerify(page: Page, isCreate: (r: Response) => boolean, publishButton: Locator, verify: Locator): Promise<[Response, Record<string, any>]> {
  const deadline = Date.now() + VERIFY_LIMIT_MS;
  let next = page.waitForResponse(isCreate, { timeout: VERIFY_LIMIT_MS });
  let closedAt: number | null = null, reclicked = false;
  while (Date.now() < deadline) {
    const got = await Promise.race([next.then((r) => r, () => null), new Promise<undefined>((r) => setTimeout(r, 1_000))]);
    if (got) {
      const body = await got.json().catch(() => ({} as Record<string, any>));
      if (body.status_code !== undefined) return [got, body];
      next = page.waitForResponse(isCreate, { timeout: Math.max(1, deadline - Date.now()) });
      continue;
    }
    if (got === null) break;
    if (await verify.isVisible().catch(() => false)) { closedAt = null; continue; }
    closedAt ??= Date.now();
    if (!reclicked && Date.now() - closedAt > 15_000) { reclicked = true; await publishButton.click().catch(() => {}); }
  }
  throw PlatformError.failed(`抖音要求短信验证（确认本人操作），${VERIFY_LIMIT_MS / 60_000} 分钟内没有完成，请验证后重发`);
}

/** 等页面就绪（ready 出现）或出现登录页，先到为准 */
async function ensureLoggedIn(page: Page, ready: Locator) {
  const login = page.getByText("扫码登录").first();
  const first = await Promise.race([
    ready.waitFor({ state: "attached", timeout: 30_000 }).then(() => "ready"),
    login.waitFor({ timeout: 30_000 }).then(() => "login"),
  ]).catch(() => "timeout");
  if (first === "login" || /passport/.test(page.url())) throw PlatformError.loginRequired();
  if (first === "timeout") throw PlatformError.failed("发布页 30 秒内没有加载出来");
}
