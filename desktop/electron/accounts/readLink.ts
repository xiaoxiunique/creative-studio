import type { LinkPage } from '../../server/publish/bridge';
import { evaluate, hiddenWindow, loadPage, waitFor } from './ports';
import type { AccountRef } from './types';

// 优先读分享详情，而不是外层 main 中的推荐流、侧栏或登录入口。
const selectors = [
  '#noteContainer', '.note-detail-mask', '[data-e2e="video-detail"]', '[data-e2e="video-desc"]',
  '.feed-detail', '#js_content', 'article', 'main',
];

export async function readAccountLink(account: AccountRef, url: string) {
  if (!/^https?:$/.test(new URL(url).protocol)) throw Error('未找到网页地址');
  const win = hiddenWindow(account.partition, '读取分享内容');
  try {
    const contents = win.webContents;
    await loadPage(contents, url);
    await waitFor(contents, `${JSON.stringify(selectors)}.some(s => document.querySelector(s)?.innerText.trim()) ||
      /登录后查看|请先登录|扫码登录|安全验证/.test(document.body.innerText)`);
    return await evaluate<LinkPage>(contents, `
      const root = args.selectors.map(s => document.querySelector(s)).find(el => el?.innerText.trim());
      const text = root?.innerText.trim();
      if (!text && /登录|扫码/.test(document.body.innerText)) throw Error('账号登录已失效或页面要求重新登录');
      if (!text && /验证/.test(document.body.innerText)) throw Error('页面要求验证');
      if (!text) throw Error('没有读到分享内容');
      const media = root.closest('[data-e2e="feed-active-video"], .video-detail') || root;
      return {
        text,
        images: [...media.querySelectorAll('img')].map(i => ({ src: i.currentSrc || i.dataset.src || i.src, alt: i.alt })),
        videos: [...media.querySelectorAll('video')].map(v => ({
          src: v.currentSrc || v.src, poster: v.poster, duration: v.duration, title: v.title
        }))
      };
    `, { selectors });
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
