import { chromium, type Browser, type Page } from 'playwright-core';
import { PlatformError } from './types';

/** Playwright connects to the same Electron browser (CDP), so the account partition stays intact. */
let cdpPort = 9245;
export function setCdpPort(port: number) { cdpPort = port; }

export async function connectToApp(): Promise<Browser> {
  return chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { isLocal: true });
}

export async function pageByTargetId(browser: Browser, targetId: string): Promise<Page> {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      const cdp = await context.newCDPSession(page);
      const { targetInfo } = await cdp.send('Target.getTargetInfo');
      await cdp.detach();
      if (targetInfo.targetId === targetId) return page;
    }
  }
  throw PlatformError.failed('没找到账号的后台页（调试端口里没有这个页面）');
}

export class PublishStepError extends PlatformError {
  readonly step: string;
  constructor(step: string, message: string) {
    super('failed', `浏览器发布在「${step}」这一步失败：${message}`);
    this.step = step;
  }
}
