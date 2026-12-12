import { expect, test } from 'bun:test';
import { cookieSetDetails } from '../server/publish/cookies';

test('粘贴 Cookie 串给非视频号平台补默认域', () => {
  const details = cookieSetDetails({ name: 'web_session', value: 'abc' }, 'xiaohongshu');
  expect(details.url).toBe('https://www.xiaohongshu.com/');
  expect(details.domain).toBe('.xiaohongshu.com');
});

test('视频号保持 host-only，__Host- 强制 host-only 与根路径', () => {
  const channels = cookieSetDetails({ name: 'sessionid', value: 'abc' }, 'channels');
  expect(channels.url).toBe('https://channels.weixin.qq.com/');
  expect(channels.domain).toBeUndefined();
  const host = cookieSetDetails({ name: '__Host-x', value: 'abc', domain: '.weibo.com', path: '/x' }, 'weibo');
  expect(host.domain).toBeUndefined();
  expect(host.path).toBe('/');
});

test('sameSite none 映射成 no_restriction', () => {
  expect(cookieSetDetails({ name: 'SUB', value: 'x', sameSite: 'none' }, 'weibo').sameSite).toBe('no_restriction');
  expect(cookieSetDetails({ name: 'SUB', value: 'x', sameSite: 'lax' }, 'weibo').sameSite).toBe('lax');
});
