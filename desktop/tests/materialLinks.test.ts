import { beforeEach, expect, test } from 'bun:test';
import { readLink } from '../server/materialLinks';
import { saveAccount, updateAccountStatus } from '../server/publish/store';
import { freshHome } from './helpers';

beforeEach(freshHome);

test('公开文章只提取正文及媒体，不把脚本和导航当成素材', async () => {
  const page = await readLink('分享 https://zhuanlan.zhihu.com/p/123 。', {
    fetchPage: async url => {
      expect(url).toBe('https://zhuanlan.zhihu.com/p/123');
      return new Response('<body><nav>推荐</nav><article>涨潮 <b>12:00</b><script>广告</script><img alt="潮汐" src="/a.jpg"><video src="/a.mp4"></video></article></body>');
    },
  });
  expect(page.text).toContain('12:00');
  expect(page.text).not.toMatch(/广告|推荐/);
  expect(JSON.stringify(page.images)).toContain('潮汐');
  expect(JSON.stringify(page.videos)).toContain('a.mp4');
});

test('短链按平台使用本机账号分区，失效时不能把登录墙当正文', async () => {
  const account = saveAccount({ platform: 'xiaohongshu', nickname: '试用', uid: 'a', partition: 'persist:acct-test' });
  const url = 'https://xhslink.com/a/test';
  const fetchPage = async () => new Response('<body>请登录后查看</body>');
  const page = await readLink(url, { fetchPage, async readAccount(a, link) {
    expect(a.partition).toBe(account.partition);
    expect(link).toBe(url);
    return { text: '潮汐', images: [{ src: 'a' }], videos: [{ src: 'v' }] };
  } });
  expect(page.text).toBe('潮汐');
  updateAccountStatus(account.id, 'expired', '登录失效');
  await expect(readLink(url, { fetchPage })).rejects.toThrow(/登录.*失效/);
});
