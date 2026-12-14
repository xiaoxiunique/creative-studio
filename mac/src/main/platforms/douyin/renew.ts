import type { Page } from "playwright-core";
import type { Account } from "@shared/types";
import { ports } from "../../../ports";
import type { PageHandle } from "../../../ports/page";
import { log } from "../../log";
import { askSmsCode, maskPhone } from "../../smsRelay";
import { PlatformError, sleep, type PlatformProfile } from "../common";
import { profileFromPage } from "./adapter";
import { connectToApp, pageByTargetId } from "./publish";

/// 抖音自动续登录：抖音网页没有微信登录，用创作者中心登录页的「验证码登录」——填账号存的登录手机号、点「获取验证码」，
/// 再通过 amux 的短信中转请用户在手机 App 上填验证码，填回来点「登录」，认出还是这个抖音号才算成。
/// 要先给账号存登录手机号（extra.loginPhone，set_login_phone 工具）。点「获取验证码」后要是弹滑块，就不硬过，留给人手动扫码。

const LOGIN = "https://creator.douyin.com/";
const CODE_WAIT_MS = 10 * 60_000;

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[\s-]/g, "").replace(/^\+?86/, "");
  if (!/^1\d{10}$/.test(digits)) throw PlatformError.failed(`手机号不对：${raw}（要 11 位大陆手机号）`);
  return digits;
}

export function loginPhone(account: Account): string | null {
  return account.extra?.loginPhone || null;
}

async function loggedIn(page: Page, handle: PageHandle): Promise<PlatformProfile | null> {
  if (!/creator\.douyin\.com\/creator-micro/.test(page.url())) return null;
  return profileFromPage(handle).catch(() => null);
}

async function captchaShown(page: Page): Promise<boolean> {
  const frames = page.frames().some((f) => /verify|captcha/.test(f.url()));
  const text = await page.getByText(/请完成下列验证|拖动.*滑块|按住左边按钮/).first().isVisible().catch(() => false);
  return frames || text;
}

async function run(page: Page, handle: PageHandle, account: Account, phone: string): Promise<PlatformProfile> {
  await page.goto(LOGIN, { waitUntil: "domcontentloaded" });
  const already = await loggedIn(page, handle);
  if (already) return already;
  await page.getByText("验证码登录", { exact: true }).first().click({ timeout: 20_000 });
  const phoneBox = page.getByPlaceholder("请输入手机号").first();
  await phoneBox.click();
  await phoneBox.pressSequentially(phone, { delay: 80 });
  await page.getByText("获取验证码", { exact: true }).first().click();
  await sleep(3000);
  if (await captchaShown(page)) throw PlatformError.failed("点「获取验证码」后抖音要滑块验证，没法自动续：请手动扫码登录");
  const sms = await askSmsCode({ title: `抖音 · ${account.nickname}`, purpose: "重新登录", phone: maskPhone(phone), sent: true });
  let code: string;
  try {
    code = await sms.wait(CODE_WAIT_MS);
  } catch (error) {
    await sms.cancel();
    throw PlatformError.failed(`没等到验证码：${error instanceof Error ? error.message : String(error)}`);
  }
  const codeBox = page.getByPlaceholder("请输入验证码").first();
  await codeBox.click();
  await codeBox.pressSequentially(code.trim(), { delay: 80 });
  // 协议勾选框（有的话）
  const agree = page.locator("input[type=checkbox]").first();
  if (await agree.isVisible().catch(() => false) && !(await agree.isChecked().catch(() => true))) await agree.check().catch(() => {});
  await page.getByRole("button", { name: "登录", exact: true }).first().click();
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    await sleep(2000);
    if (await captchaShown(page)) throw PlatformError.failed("登录时抖音要滑块 / 身份验证：请手动扫码登录");
    const profile = await loggedIn(page, handle);
    if (!profile) continue;
    if (profile.uid && profile.uid !== account.uid) throw PlatformError.failed(`登进来的是「${profile.nickname}」，不是「${account.nickname}」`);
    await ports().partition.flushCookies(account.partition);
    return profile;
  }
  throw PlatformError.failed("填了验证码 60 秒还没登进创作者中心");
}

export function renew(account: Account): Promise<PlatformProfile> {
  const phone = loginPhone(account);
  if (!phone) return Promise.reject(PlatformError.failed("这个抖音号没存登录手机号，没法用短信自动续：先用 set_login_phone 存一下"));
  return ports().page.withWorker(account, async (handle) => {
    const targetId = ports().page.workerTargetId(account.id);
    if (!targetId) throw PlatformError.failed("后台页没有准备好");
    const browser = await connectToApp();
    try {
      const profile = await run(await pageByTargetId(browser, targetId), handle, account, phone);
      log.info("Renew", `${account.id} 用短信验证码重新登录成功`);
      return profile;
    } finally {
      // 只断开 CDP，不关 App
      await browser.close().catch(() => {});
    }
  });
}
