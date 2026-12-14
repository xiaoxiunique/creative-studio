import { existsSync } from "node:fs";
import type { Page } from "playwright-core";
import type { Account } from "@shared/types";
import { ports, type PageHandle } from "../../../ports";
import { log } from "../../log";
import { PlatformError, type PlatformPost, type PostPage } from "../common";
import { connectToApp, pageByTargetId, PublishStepError } from "../douyin/publish";
import { inspect, isSameAccount } from "./adapter";

/// 视频号发表：在账号的后台页里按「视频号助手」网页操作（上传视频、填描述和短标题、不显示位置、声明原创、点发表），
/// 以 post_create 的响应（errCode 0）为准。网页没有「仅自己可见」，发出去就是公开的。
/// 表单在 wujie 微前端的 shadow DOM 里，Playwright 的定位器能直接穿进去。

const CREATE = "https://channels.weixin.qq.com/platform/post/create";
const LIST = "https://channels.weixin.qq.com/platform/post/list";
/// 视频上传 + 转码：1 GB 多的长视频按 1 MB/s 左右传要 20 分钟上下；和 YouTube、小红书一样等 60 分钟（amux 那边一次调用给 65 分钟）
const UPLOAD_LIMIT_MS = 60 * 60_000;
/// 点了发表之后这么久一个接口都没调，就算卡住
const QUIET_LIMIT_MS = 120_000;
/// 点了发表还没发出 post_create、也没弹框，隔这么久再点一次
const RECLICK_MS = 8_000;

export interface ChannelsDraft {
  video: string;
  desc: string;
  shortTitle: string | null;
  /** 勾「声明原创」并同意《原创声明须知》 */
  original: boolean;
  dryRun: boolean;
}

/** 短标题只收文字、数字、空格和书名号、引号、冒号、加号、问号、百分号、摄氏度；别的符号（逗号、感叹号、顿号…）网页标红、发表按钮一直灰着。
 *  换成空格（网页提示「逗号可用空格代替」），换完不到 6 个字就不填 */
export function cleanShortTitle(title: string | null): string | null {
  if (!title) return null;
  const cleaned = title.replace(/[^\p{L}\p{N}\s《》“”"‘’'：:+＋？?%％℃]/gu, " ").replace(/\s+/g, " ").trim();
  return [...cleaned].length >= 6 ? [...cleaned].slice(0, 16).join("") : null;
}

/** 默认声明原创；明确传 original: false 才不声明 */
export function wantsOriginal(args: { original?: unknown }): boolean {
  return args.original !== false;
}

/** 在账号的后台页上跑一段 Playwright */
/** 后台页登着的是不是这个号：登着别的号（比如续登录授权进来的是另一个号）就报错，不拿别人的作品当这个号的、也不往别人的号上发；
 *  页面认不出来时照常往下走，由后面的步骤判断 */
export async function confirmAccount(account: Account, page: PageHandle): Promise<void> {
  await ports().page.load(page, "https://channels.weixin.qq.com/platform/home");
  const state = await inspect(page, account.partition);
  if (state.kind === "signedOut") throw PlatformError.loginRequired();
  if (state.kind === "signedIn" && !isSameAccount(account, state.profile)) {
    throw PlatformError.failed(`当前视频号网页属于另一个视频号「${state.profile.nickname}」，不是「${account.nickname}」，请重新登录`);
  }
}

export function onWorkerPage<T>(account: Account, body: (page: Page) => Promise<T>): Promise<T> {
  return ports().page.withWorker(account, async (handle) => {
    await confirmAccount(account, handle);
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

export function publish(account: Account, draft: ChannelsDraft): Promise<{ dryRun?: boolean; objectId?: string | null }> {
  if (!existsSync(draft.video)) throw PlatformError.failed(`找不到文件：${draft.video}`);
  return onWorkerPage(account, (page) => run(page, draft));
}

async function run(page: Page, draft: ChannelsDraft) {
  let step = "打开发表页";
  try {
    await page.goto(CREATE, { waitUntil: "domcontentloaded" });
    const fileInput = page.locator('input[type="file"][accept*="video"]').first();
    await ensureLoggedIn(page, fileInput);

    step = "上传视频";
    await fileInput.setInputFiles(draft.video);

    step = "填描述";
    const editor = page.locator(".input-editor").first();
    await editor.click();
    await page.keyboard.type(draft.desc, { delay: 15 });
    // 打 # 会弹话题联想，收起它，免得盖住后面的控件
    await page.keyboard.press("Escape").catch(() => {});

    const shortTitle = cleanShortTitle(draft.shortTitle);
    if (shortTitle) {
      step = "填短标题";
      await page.getByPlaceholder("填写短标题有机会获得更多流量").fill(shortTitle);
    }

    step = "不显示位置";
    await page.locator(".position-display-wrap").first().click();
    await page.getByText("不显示位置", { exact: true }).first().click();

    step = "等视频上传完";
    const publishButton = page.getByRole("button", { name: "发表", exact: true });
    await waitUntilReady(page, publishButton);

    if (draft.original) {
      step = "声明原创";
      await declareOriginal(page);
    }
    if (draft.dryRun) return { dryRun: true };

    step = "发表";
    // 点了之后网页调了哪些接口：卡住时报出来，看得出停在哪
    const calls: string[] = [];
    let lastCall = Date.now();
    let sent = false;
    const onRequest = (r: { url(): string }) => { if (r.url().includes("post/post_create")) sent = true; };
    page.on("request", onRequest);
    const record = (r: { url(): string; status(): number }) => {
      const m = r.url().match(/mmfinderassistant-bin\/(post\/[a-z_]+)/);
      if (m) {
        calls.push(`${m[1]} ${r.status()}`);
        lastCall = Date.now();
      }
    };
    page.on("response", record);
    const created = page.waitForResponse((r) => r.url().includes("post/post_create"), { timeout: UPLOAD_LIMIT_MS });
    await publishButton.click();
    // 发表只认「上传完、封面生成好、视频处理完」：没好时点了只弹「请等待完成后再发表」，网页不会自己再发，得再点
    let lastClick = Date.now();
    const reclick = async () => {
      if (sent || Date.now() - lastClick < RECLICK_MS || !(await isReady(page, publishButton))) return;
      lastClick = Date.now();
      log.info("ChannelsPublish", "点了发表没发出去，再点一次");
      await publishButton.click().catch(() => {});
    };
    const response = await answerDialogsUntil(page, created, () => Date.now() - lastCall, reclick).catch(async (error: Error) => {
      const shown = (await page.locator(".weui-desktop-toast:visible, .weui-desktop-dialog:visible").allInnerTexts().catch(() => []))
        .map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ");
      throw new Error(`${error.message.split("\n")[0]}；点发表后调过：${calls.join("、") || "无"}${shown ? `；页面上：${shown.slice(0, 200)}` : ""}`);
    }).finally(() => {
      page.off("response", record);
      page.off("request", onRequest);
    });
    const body = await response.json().catch(() => ({} as Record<string, any>));
    // post_create 回的是 201
    if (!response.ok() || body.errCode !== 0) {
      throw new Error(`发表接口返回 HTTP ${response.status()}，errCode ${body.errCode ?? "无"} ${body.errMsg ?? ""}`.trim());
    }
    const objectId = body.data?.objectId ?? body.data?.exportId ?? null;
    log.info("ChannelsPublish", `发表成功 ${objectId ?? ""}`);
    return { objectId };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    log.error("ChannelsPublish", `${step} 失败：${(error as Error).message}`);
    throw new PublishStepError(step, (error as Error).message.split("\n")[0]);
  }
}

/** 勾表单里的「声明原创」，在弹出的「原创权益」里勾同意、点「声明原创」；最后表单上要是勾着的 */
async function declareOriginal(page: Page) {
  const box = page.locator(".declare-original-checkbox").first();
  // 新号（还没开通原创）的发表页上没有这一项：不声明，照常发
  if (!(await box.isVisible().catch(() => false))) {
    log.info("ChannelsPublish", "发表页上没有「声明原创」（这个号还不能声明原创），不声明直接发");
    return;
  }
  const input = box.locator('input[type="checkbox"]');
  if (await input.isChecked().catch(() => false)) return;
  await box.locator("label").first().click();
  const dialog = page.locator(".weui-desktop-dialog:visible").filter({ hasText: "原创权益" });
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await dialog.locator("label.ant-checkbox-wrapper").first().click();
  await dialog.getByRole("button", { name: "声明原创", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 10_000 });
  if (!(await input.isChecked())) throw new Error("点了声明原创，表单上还是没勾上");
}

/**
 * 点了发表之后等 post_create：问要不要声明原创就选「直接发表」（要声明的已经在表单里声明过了）；
 * 弹出别的框（平台的提示、拦截）超过 10 秒没变，就把框里的话报出来，不干等到超时；
 * 网页 QUIET_LIMIT_MS 里一个接口都没调，也不再等。没框的时候交给 reclick 看要不要再点发表。
 */
async function answerDialogsUntil<T>(page: Page, created: Promise<T>, quietFor: () => number, reclick: () => Promise<void>): Promise<T> {
  let done = false;
  const settled = created.finally(() => { done = true; });
  const direct = page.getByRole("button", { name: "直接发表", exact: true });
  const dialogs = page.locator(".weui-desktop-dialog:visible");
  let shown = "";
  let since = 0;
  while (!done) {
    if (await direct.isVisible().catch(() => false)) await direct.click().catch(() => {});
    const text = (await dialogs.allInnerTexts().catch(() => [])).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ");
    if (text && text === shown) {
      if (Date.now() - since > 10_000) throw new Error(`发表后弹出：${text.slice(0, 200)}`);
    } else {
      shown = text;
      since = Date.now();
    }
    if (!text && !done) await reclick();
    if (quietFor() > QUIET_LIMIT_MS) throw new Error(`发表后 ${QUIET_LIMIT_MS / 1000} 秒网页没有动静`);
    await Promise.race([settled.catch(() => {}), new Promise((r) => setTimeout(r, 1_000))]);
  }
  return settled;
}

/** 「发表」不灰，视频区也没有上传进度或「正在处理文件」（这时按钮已经亮了，但点了没用） */
async function isReady(page: Page, button: ReturnType<Page["getByRole"]>) {
  const className = (await button.getAttribute("class").catch(() => "")) ?? "";
  if (className.includes("disabled") || !(await button.isEnabled().catch(() => false))) return false;
  const busy = await page.locator(".media-progress:visible").count().catch(() => 0)
    || await page.getByText("正在处理文件").filter({ visible: true }).count().catch(() => 0);
  return !busy;
}

async function waitUntilReady(page: Page, button: ReturnType<Page["getByRole"]>) {
  const deadline = Date.now() + UPLOAD_LIMIT_MS;
  while (Date.now() < deadline) {
    if (await isReady(page, button)) return;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`视频 ${UPLOAD_LIMIT_MS / 60_000} 分钟还没处理完`);
}

/** 等页面就绪（ready 出现）或跳去登录页，先到为准 */
async function ensureLoggedIn(page: Page, ready: ReturnType<Page["locator"]>) {
  const first = await ready.waitFor({ state: "attached", timeout: 30_000 }).then(() => "ready").catch(() => "timeout");
  if (/\/login/.test(page.url())) throw PlatformError.loginRequired();
  if (first === "timeout") throw PlatformError.failed("发表页 30 秒内没有加载出来");
}

/** 翻页游标 `页码|上一页的 lastBuff`；没有就是第 1 页 */
export function channelsCursor(cursor: string | null): { page: number; buff: string } {
  if (!cursor) return { page: 1, buff: "" };
  const at = cursor.indexOf("|");
  const page = Number(at < 0 ? cursor : cursor.slice(0, at));
  return { page: Number.isFinite(page) && page > 1 ? page : 1, buff: at < 0 ? "" : cursor.slice(at + 1) };
}

/** 下一页的游标；没有更多（或这一页是空的）就是 null */
export function channelsNext(page: number, data: { continueFlag?: unknown; lastBuff?: unknown; list?: unknown[] }): string | null {
  return data.continueFlag && (data.list?.length ?? 0) > 0 ? `${page + 1}|${data.lastBuff ?? ""}` : null;
}

/** 已发表的视频，一页 20 条：从「内容管理」页自己拉列表的接口里读；第 2 页起用它那次请求的参数接着翻 */
export function fetchPosts(account: Account, cursor: string | null): Promise<PostPage> {
  return onWorkerPage(account, async (page) => {
    const listed = page.waitForResponse((r) => r.url().includes("post/post_list"), { timeout: 30_000 });
    await page.goto(LIST, { waitUntil: "domcontentloaded" });
    if (/\/login/.test(page.url())) throw PlatformError.loginRequired();
    const first = await listed;
    let body = await first.json().catch(() => ({} as Record<string, any>));
    const { page: n, buff } = channelsCursor(cursor);
    if (n > 1) {
      const base = JSON.parse(first.request().postData() ?? "{}");
      const url = first.url();
      body = await page.evaluate(async ({ url, req }) => {
        const r = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
        return r.json();
      }, { url, req: { ...base, currentPage: n, rawKeyBuff: buff, timestamp: String(Date.now()) } });
    }
    if (body.errCode !== 0) throw PlatformError.failed(`作品列表返回 errCode ${body.errCode ?? "无"} ${body.errMsg ?? ""}`.trim());
    const data = body.data ?? {};
    const posts = ((data.list ?? []) as any[]).map(postFrom);
    return { posts, nextCursor: channelsNext(n, data) };
  });
}

export function postFrom(item: any): PlatformPost {
  const media = item.desc?.media?.[0] ?? {};
  const shortTitle = item.desc?.shortTitle?.[0]?.shortTitle ?? null;
  return {
    id: String(item.objectId ?? item.exportId ?? ""),
    type: "video",
    title: shortTitle,
    text: item.desc?.description ?? null,
    coverUrl: media.coverUrl ?? media.thumbUrl ?? null,
    url: null,
    // visibleType 1 是公开
    visibility: item.visibleType === 1 ? "public" : "private",
    publishedAt: item.createTime ? item.createTime * 1000 : null,
    metrics: {
      views: item.readCount ?? 0, likes: item.likeCount ?? 0, comments: item.commentCount ?? 0,
      shares: item.forwardCount ?? 0, favorites: item.favCount ?? 0,
      ...(typeof item.fullPlayRate === "number" ? { completionRate: item.fullPlayRate } : {}),
    },
    extra: {},
  };
}
