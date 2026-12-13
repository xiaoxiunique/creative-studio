import { bridgeAccountOf } from './publish/accounts';
import { bridge, type BridgeAccount, type LinkPage } from './publish/bridge';
import { listAccounts } from './publish/store';
import type { PublishPlatform } from './types';

const domains: Record<PublishPlatform, string[]> = {
  xiaohongshu: ['xiaohongshu.com', 'xhslink.com'],
  douyin: ['douyin.com', 'iesdouyin.com'],
  channels: ['weixin.qq.com'],
  kuaishou: ['kuaishou.com', 'gifshow.com'],
  bilibili: ['bilibili.com', 'b23.tv'],
  weibo: ['weibo.com', 'weibo.cn'],
};

export function sharedUrl(text: string) {
  return text.match(/https?:\/\/[^\s<>"，。！？、；「」【】]+/i)?.[0].replace(/[.)）]+$/, '');
}

type Reader = {
  fetchPage?: (url: string) => Promise<Response>;
  readAccount?: (account: BridgeAccount, url: string) => Promise<LinkPage>;
};

function checked(page: LinkPage): LinkPage {
  const text = page.text.trim();
  if (/登录后(查看|阅读|继续)|请先登录|扫码登录|登录已失效|登录后才/.test(text)) throw Error('页面要求登录，未读到正文');
  if (/安全验证|完成验证后继续|访问过于频繁/.test(text)) throw Error('页面要求验证，未读到正文');
  if (!text || /^(加载中[.…。]*|页面不存在|内容已删除|笔记不存在)$/.test(text)) throw Error('没有读到页面正文');
  return { ...page, text };
}

async function publicPage(response: Response, url: string): Promise<LinkPage> {
  if (!response.ok) throw Error('页面读取失败（HTTP ' + response.status + '）');
  const mime = response.headers.get('content-type');
  if (mime && !/text\/|html|xml/i.test(mime)) throw Error('链接未返回可读取的网页正文');
  const html = await response.text();
  if (!/<[a-z][^>]*>/i.test(html)) return checked({ text: html });
  const clean = new HTMLRewriter().on('script, style, nav, footer, noscript, template, aside, [hidden]', {
    element(el) { el.remove(); },
  }).transform(html);
  const root = /<article\b/i.test(clean) ? 'article' : /<main\b/i.test(clean) ? 'main' : 'body';
  const images: NonNullable<LinkPage['images']> = [], videos: NonNullable<LinkPage['videos']> = [];
  const absolute = (src: string | null) => {
    if (!src || !URL.canParse(src, response.url || url)) return;
    const parsed = new URL(src, response.url || url);
    if (/^https?:$/.test(parsed.protocol)) return parsed.href;
  };
  const chunks: string[] = [];
  new HTMLRewriter()
    .on(root, { text(t) { chunks.push(t.text); } })
    .on(root + ' img', { element(el) {
      images.push({ src: absolute(el.getAttribute('data-src') || el.getAttribute('src')), alt: el.getAttribute('alt') ?? '' });
    } })
    .on(root + ' video, ' + root + ' video source', { element(el) {
      videos.push({ src: absolute(el.getAttribute('src')), poster: absolute(el.getAttribute('poster')) });
    } })
    .transform(root === 'body' && !/<body\b/i.test(clean) ? '<body>' + clean + '</body>' : clean);
  return checked({ text: chunks.join(' ').replace(/\s+/g, ' '), images, videos });
}

export async function readLink(text: string, reader: Reader = {}): Promise<LinkPage> {
  const url = sharedUrl(text);
  if (!url || !URL.canParse(url)) throw Error('未找到可读取的网页地址');
  const host = new URL(url).hostname;
  const platform = (Object.keys(domains) as PublishPlatform[]).find(p =>
    domains[p].some(domain => host === domain || host.endsWith('.' + domain)));
  const accounts = platform && host !== 'mp.weixin.qq.com' ? listAccounts().filter(a => a.platform === platform) : [];
  const read = reader.readAccount ?? ((account, link) => {
    const client = bridge();
    if (!client.readLink) throw Error('请打开桌面客户端读取链接');
    return client.readLink(account, link);
  });
  let reason: string | undefined;
  for (const account of accounts.sort((a, b) => Number(b.status === 'ok') - Number(a.status === 'ok'))) {
    if (account.status === 'expired') { reason ??= '账号登录已失效'; continue; }
    try { return checked(await read(bridgeAccountOf(account), url)); }
    catch (error) { reason = (error as Error).message; }
  }
  // 未登录也可能是公开文章；只有拿到正文才能进入概括流程。
  try {
    const response = await (reader.fetchPage ?? fetch)(url);
    return await publicPage(response, url);
  } catch (error) {
    throw Error(reason ?? (error as Error).message);
  }
}
