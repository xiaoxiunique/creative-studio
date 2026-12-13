import { beforeEach, afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server/http/app';
import { workDir } from '../server/paths';
import { coverPath } from '../server/media/cover';
import { createProject, updateProject } from '../server/projects';
import { stores } from '../server/store';
import { database } from '../server/db';
import type { Publication, PublishPlatform, Version, Work } from '../server/types';
import { requestPublish, waitForPublishes } from '../server/publish/publish';
import { addVersion } from '../server/production/produce';
import { setPublishBridgeForTest, BridgeError, type PublishBridge } from '../server/publish/bridge';
import { saveAccount, updateAccountStatus } from '../server/publish/store';
import { draftFor, PLATFORM_LABEL } from '../server/publish/targets';
import { replyInProjectChat } from '../server/projectChat';
import { fakeAgent, freshHome } from './helpers';

let srv: ReturnType<typeof startServer>;
const auth = () => ({ Authorization: `Bearer ${srv.token}` });
const api = (path: string, init: RequestInit = {}) =>
  fetch(srv.url + path, { ...init, headers: { ...auth(), ...(init.headers ?? {}) } });

const PLATFORMS: PublishPlatform[] = ['xiaohongshu', 'douyin', 'channels', 'kuaishou', 'weibo', 'bilibili'];

function fakeBridge() {
  const calls: Array<{ platform: PublishPlatform; title: string; video: string; visibility?: string }> = [];
  const bridge: PublishBridge & { calls: typeof calls; next: null | 'timeout' | 'loginRequired' } = {
    calls, next: null,
    async login() { return { profile: { uid: 'u', nickname: '测试号' }, partition: 'persist:acct-test' }; },
    async check() { return { status: 'ok', detail: '正常', profile: { uid: 'u', nickname: '测试号' } }; },
    async publish(account, pkg) {
      calls.push({ platform: account.platform, title: pkg.title, video: pkg.video, visibility: pkg.visibility });
      if (bridge.next === 'timeout') { bridge.next = null; throw new BridgeError('超时', 'timeout'); }
      if (bridge.next === 'loginRequired') { bridge.next = null; throw new BridgeError('登录已失效', 'loginRequired'); }
      return { url: `https://example.test/${account.platform}/1` };
    },
    async importAccount(input) {
      return { partition: `persist:acct-imported-${input.uid}` };
    },
    async remove() {},
  };
  return bridge;
}

function formalWork(): Work {
  const p = createProject({ name: '发布测试', type: 'personal-ip', settings: { destination: 'xiaohongshu' } });
  const id = 'wrk_publish_test';
  mkdirSync(workDir(id), { recursive: true });
  const video = join(workDir(id), 'v1.mp4');
  writeFileSync(video, 'video');
  writeFileSync(coverPath(id, 1), 'cover');
  writeFileSync(join(workDir(id), 'publish.json'), JSON.stringify({
    title: '一条测试标题', body: '正文\n\n#测试', tags: ['测试', '拾帧'], versionN: 1, destination: 'xiaohongshu',
  }));
  const version: Version = {
    n: 1, parent: null, createdAt: new Date().toISOString(), video,
    edit: { segments: [{ id: 'a', src: { start: 0, end: 1 }, caption: '第一句', overlays: [], by: { agent: 'manual' } }] },
    by: { agent: 'manual' }, note: '第一版', changedSegmentIds: ['a'],
  };
  const work: Work = {
    id, projectId: p.id, topicId: null, title: '发布测试', script: '第一句', takeFile: null, transcript: null,
    currentVersion: 1, versions: [version], comments: [], createdAt: new Date().toISOString(), preparedVersion: 1,
  };
  stores.works.put(work);
  return work;
}

function account(platform: PublishPlatform) {
  const saved = saveAccount({
    platform, uid: platform + '-uid', nickname: PLATFORM_LABEL[platform] + '号', handle: platform,
    partition: `persist:acct-${platform}`,
  });
  return updateAccountStatus(saved.id, 'ok', '已检测');
}

beforeEach(() => {
  freshHome();
  srv = startServer({ port: 0, hostname: '127.0.0.1' });
});
afterEach(() => {
  srv.stop();
  setPublishBridgeForTest(null);
  delete process.env.SHUSHU_HOME;
});

test('draftFor 覆盖六个平台的标题与正文规则', () => {
  const pkg = { title: '这是一个很长很长的标题, 带逗号!', body: '正文', tags: ['#一', '二'] };
  for (const platform of PLATFORMS) {
    const draft = draftFor(platform, pkg);
    expect(draft.body.length).toBeGreaterThan(0);
    expect(draft.title.length).toBeGreaterThan(0);
    if (platform === 'bilibili') expect(draft.tags.length).toBe(2);
    if (platform === 'channels') expect(draft.shortTitle === null || [...draft.shortTitle].length >= 6).toBe(true);
  }
  expect([...(draftFor('xiaohongshu', pkg).title)].length).toBeLessThanOrEqual(20);
});

test('六个平台在假上传下走完上传 → 提交 → 记录结果', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const accounts = PLATFORMS.map(account);
  const result = requestPublish(work.id, 1, accounts.map(a => a.id));
  expect(result.publications).toHaveLength(6);
  await waitForPublishes();
  const records = await (await api(`/api/works/${work.id}/publications`)).json() as Publication[];
  expect(records).toHaveLength(6);
  for (const record of records) {
    expect(record.status).toBe('success');
    expect(record.url).toBe(`https://example.test/${record.platform}/1`);
  }
  expect(bridge.calls.map(c => c.platform).sort()).toEqual([...PLATFORMS].sort());
});

test('同一版本同一账号不重复发布，全部跳过时报 409', async () => {
  setPublishBridgeForTest(fakeBridge());
  const work = formalWork();
  const a = account('xiaohongshu');
  requestPublish(work.id, 1, [a.id]);
  await waitForPublishes();
  const again = await api(`/api/works/${work.id}/publish-to`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionN: 1, accountIds: [a.id] }),
  });
  expect(again.status).toBe(409);
  expect((await again.json()).error).toContain('已经发过');
});

test('超时先记成不确定，核对后显式重试才再发一次', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const a = account('douyin');
  bridge.next = 'timeout';
  requestPublish(work.id, 1, [a.id]);
  await waitForPublishes();
  const records = await (await api(`/api/works/${work.id}/publications`)).json() as Publication[];
  expect(records[0].status).toBe('uncertain');
  const direct = await api(`/api/works/${work.id}/publish-to`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionN: 1, accountIds: [a.id] }),
  });
  expect(direct.status).toBe(409);
  expect((await direct.json()).error).toContain('不确定');
  const retry = await api(`/api/works/${work.id}/publish-to`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ versionN: 1, accountIds: [a.id], retryUncertain: true }),
  });
  expect(retry.status).toBe(200);
  await waitForPublishes();
  expect(bridge.calls).toHaveLength(2);
});

test('没有 Electron 时发布接口明确报错', async () => {
  setPublishBridgeForTest(null);
  const work = formalWork();
  const a = account('bilibili');
  const response = await api(`/api/works/${work.id}/publish-to`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionN: 1, accountIds: [a.id] }),
  });
  expect(response.status).toBe(503);
  expect((await response.json()).error).toBe('发布需要打开桌面客户端');
  const status = await (await api('/api/accounts/bridge')).json();
  expect(status).toEqual({ available: false, reason: '发布需要打开桌面客户端' });
});

test('自动发布只在正式版上触发，草稿不触发', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const a = account('weibo');
  updateProject(work.projectId, { settings: { autoPublishAccounts: [a.id] } });
  const original = stores.works.version(work.id, 1)!;
  const setVersion = (version: Version) => database().query('UPDATE versions SET data = ? WHERE work_id = ? AND n = ?')
    .run(JSON.stringify(version), work.id, 1);
  setVersion({ ...original, motion: { draft: true, passed: true } as any });
  const snapshot = async () => (await (await api('/api/works/' + work.id + '/publish')).json()).snapshot;
  let reviewed = await snapshot();
  const finalize = () => api('/api/works/' + work.id + '/finalize', {
    method: 'POST', body: JSON.stringify({ versionN: 1, confirmed: true, snapshot: reviewed }),
  });
  expect((await finalize()).status).toBe(409);
  expect(bridge.calls).toHaveLength(0);

  setVersion(original);
  const other = account('douyin');
  updateProject(work.projectId, { settings: { autoPublishAccounts: [other.id] } });
  expect((await finalize()).status).toBe(409);
  reviewed = await snapshot();
  const copy = { title: '修订', body: '更新后的内容', tags: ['新话题'], versionN: 1, destination: 'xiaohongshu', snapshot: reviewed };
  const changeCopy = () => api('/api/works/' + work.id + '/publish', { method: 'PATCH', body: JSON.stringify(copy) });
  expect((await changeCopy()).status).toBe(200);
  expect((await finalize()).status).toBe(409);
  expect((await changeCopy()).status).toBe(409);
  reviewed = await snapshot();
  writeFileSync(coverPath(work.id, 1), 'changed-cover');
  expect((await finalize()).status).toBe(409);
  reviewed = await snapshot();
  expect(bridge.calls).toHaveLength(0);
  const started = (await (await finalize()).json()).publications;
  expect(started).toHaveLength(1);
  await waitForPublishes();
  expect(bridge.calls).toHaveLength(1);
  expect((await api(`/api/works/${work.id}/publications`).then(r => r.json()) as Publication[])[0].status).toBe('success');
});

test('账号检测结果写回列表，登录失效标成 expired', async () => {
  const bridge = fakeBridge();
  bridge.check = async () => ({ status: 'expired', detail: '要重新登录' });
  setPublishBridgeForTest(bridge);
  const a = account('kuaishou');
  const response = await api(`/api/accounts/${a.id}/check`, { method: 'POST' });
  expect(response.status).toBe(200);
  expect((await response.json()).status).toBe('expired');
  const list = await (await api('/api/accounts')).json();
  expect(list.accounts[0].status).toBe('expired');
  expect(list.bridge.available).toBe(true);
});


test('抖音可见范围会传到上传器并记录在发布记录里', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const a = account('douyin');
  requestPublish(work.id, 1, [a.id], { visibility: 'private' });
  await waitForPublishes();
  expect(bridge.calls[0].visibility).toBe('private');
  const records = await (await api(`/api/works/${work.id}/publications`)).json() as Publication[];
  expect(records[0].visibility).toBe('private');
});

test('从薯薯只读列出并导入账号，源分区不被修改', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shushu-'));
  process.env.SHUSHU_HOME = root;
  expect((await (await api('/api/accounts')).json()).canImport).toBe(false);
  const partition = 'acct-11111111-2222-3333-4444-555555555555';
  mkdirSync(join(root, 'Partitions', partition), { recursive: true });
  const marker = join(root, 'Partitions', partition, 'Cookies');
  writeFileSync(marker, 'original-cookie-db');
  const db = new Database(join(root, 'shushu.sqlite'), { create: true });
  db.exec(`
    CREATE TABLE account (id TEXT PRIMARY KEY, platform TEXT, uid TEXT, nickname TEXT, handle TEXT, avatarUrl TEXT,
      partition TEXT, extra TEXT DEFAULT '{}', createdAt INTEGER, updatedAt INTEGER);
    CREATE TABLE session_check (id INTEGER PRIMARY KEY, accountId TEXT, checkedAt INTEGER, result TEXT, method TEXT,
      detail TEXT, durationMs INTEGER, trigger TEXT);
  `);
  db.query('INSERT INTO account VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('weibo:42', 'weibo', '42', '导入测试号', '42', null, `persist:${partition}`, '{}', 1, 2);
  db.query('INSERT INTO session_check(accountId, checkedAt, result, method, detail, durationMs, trigger) VALUES (?,?,?,?,?,?,?)')
    .run('weibo:42', 3, 'ok', 'profile', '微博接口可访问', 1, 'login');
  db.close();

  setPublishBridgeForTest(fakeBridge());
  const listed = await (await api('/api/accounts/importable')).json();
  expect(listed.available).toBe(true);
  expect((await (await api('/api/accounts')).json()).canImport).toBe(true);
  expect(listed.accounts).toHaveLength(1);
  expect(listed.accounts[0]).toMatchObject({ id: 'weibo:42', nickname: '导入测试号', sourceStatus: 'ok' });

  const imported = await api('/api/accounts/import', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['weibo:42'] }),
  });
  expect(imported.status).toBe(200);
  const result = await imported.json();
  expect(result.accounts).toHaveLength(1);
  expect(result.accounts[0]).toMatchObject({ platform: 'weibo', status: 'ok' });
  expect(result.accounts[0].partition).toContain('acct-imported-42');
  expect(readFileSync(marker, 'utf8')).toBe('original-cookie-db');
  const accounts = await (await api('/api/accounts')).json();
  expect(accounts.accounts).toHaveLength(1);
});

function publishableVersionTwo(work: Work) {
  const video = join(workDir(work.id), 'v2.mp4');
  writeFileSync(video, 'video2');
  writeFileSync(coverPath(work.id, 2), 'cover2');
  writeFileSync(join(workDir(work.id), 'publish.json'), JSON.stringify({
    title: '第二版标题', body: '第二版正文', tags: ['测试'], versionN: 2, destination: 'xiaohongshu',
  }));
  stores.works.update(work.id, w => ({ ...w, preparedVersion: 2 }));
  return { n: 2, parent: 1, createdAt: new Date().toISOString(), video,
    edit: { segments: [{ id: 'b', src: { start: 0, end: 1 }, caption: '第二句', overlays: [], by: { agent: 'manual' as const } }] },
    by: { agent: 'manual' as const }, note: '改字幕', changedSegmentIds: ['b'] } satisfies Version;
}

test('addVersion 不会给非定稿编辑触发自动发布', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const a = account('weibo');
  updateProject(work.projectId, { settings: { autoPublishAccounts: [a.id] } });
  const version = publishableVersionTwo(work);
  addVersion(work.id, version);
  await waitForPublishes();
  expect(bridge.calls).toHaveLength(0);
  expect((await api(`/api/works/${work.id}/publications`).then(r => r.json()) as Publication[])).toHaveLength(0);
});

test('私密发布不能混选只支持公开的平台', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const douyin = account('douyin');
  const bili = account('bilibili');
  const response = await api(`/api/works/${work.id}/publish-to`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ versionN: 1, accountIds: [douyin.id, bili.id], visibility: 'private' }),
  });
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain('仅自己可见');
  await waitForPublishes();
  expect(bridge.calls).toHaveLength(0);
});

test('长视频上传中即使记录已旧也不会并发重发', async () => {
  const bridge = fakeBridge();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  bridge.publish = async (account, pkg) => {
    bridge.calls.push({ platform: account.platform, title: pkg.title, video: pkg.video, visibility: pkg.visibility });
    await gate;
    return { url: 'https://example.test/late' };
  };
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const a = account('douyin');
  requestPublish(work.id, 1, [a.id]);
  const record = (await (await api(`/api/works/${work.id}/publications`)).json() as Publication[])[0];
  database().query(`UPDATE publications SET data = json_set(data, '$.updatedAt', ?) WHERE id = ?`)
    .run(new Date(Date.now() - 20 * 60_000).toISOString(), record.id);
  let error = '';
  try { requestPublish(work.id, 1, [a.id]); } catch (e) { error = (e as Error).message; }
  expect(error).toContain('正在发布');
  expect(bridge.calls).toHaveLength(1);
  release();
  await waitForPublishes();
});

test('one deleted or expired account prevents the entire batch, including earlier valid accounts', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork();
  const good = account('weibo'), bad = account('channels');
  updateAccountStatus(bad.id, 'expired', '失效');
  for (const id of ['deleted', bad.id]) {
    expect(() => requestPublish(work.id, 1, [good.id, id])).toThrow();
    await waitForPublishes();
    expect(bridge.calls).toHaveLength(0);
    expect(await (await api('/api/works/' + work.id + '/publications')).json()).toEqual([]);
  }
});

test('edits persist and the uploader receives the edited package, not generated copy', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork(), a = account('xiaohongshu');
  const path = '/api/works/' + work.id;
  const patch = (url: string, b: object) => api(url, { method: 'PATCH', body: JSON.stringify(b) });
  expect((await patch(path, { title: '手动片名' })).status).toBe(200);
  expect(stores.works.get(work.id)!.title).toBe('手动片名');
  const data = { title: '新标题', body: '新正文', tags: ['新话题'], versionN: 1, destination: 'xiaohongshu' };
  expect((await patch(path + '/publish', { ...data, versionN: 2 })).status).toBe(409);
  expect((await patch(path + '/publish', data)).status).toBe(200);
  expect(await (await api(path + '/publish')).json()).toMatchObject(data);
  let sent = '';
  bridge.publish = async (_, pkg) => { sent = JSON.stringify(pkg); return {}; };
  requestPublish(work.id, 1, [a.id]);
  await waitForPublishes();
  for (const word of ['新标题', '新正文', '新话题']) expect(sent).toContain(word);
});

test('finalize freezes the reviewed cover before a delayed bridge reads it', async () => {
  const w = formalWork();
  const bridge = fakeBridge();
  const gate = Promise.withResolvers<void>();
  let read = '';
  bridge.publish = async (_, pkg) => {
    await gate.promise;
    read = readFileSync(pkg.cover!, 'utf8');
    return {};
  };
  setPublishBridgeForTest(bridge);
  updateProject(w.projectId, { settings: { autoPublishAccounts: [account('douyin').id] } });
  const path = '/api/works/' + w.id;
  const { snapshot } = await (await api(path + '/publish')).json();
  const result = await api(path + '/finalize', { method: 'POST', body: JSON.stringify({ versionN: 1, confirmed: true, snapshot }) });
  writeFileSync(coverPath(w.id, 1), 'replacement');
  gate.resolve();
  await waitForPublishes();
  expect(result.ok).toBe(true);
  expect(read).toBe('cover');
});

test('project assistant sees current duration, ratio and the prepared package without paths', async () => {
  const w = formalWork();
  database().query("UPDATE versions SET data = json_set(data, '$.aspectRatio', '9:16') WHERE work_id = ?").run(w.id);
  const agent = fakeAgent({ answer: () => JSON.stringify({ action: 'reply', reply: '请核对账号' }) });
  const ask = async () => {
    await replyInProjectChat(w.projectId, { text: '能直接发吗？', agent });
    return JSON.parse(agent.prompts.at(-1)!.split('\n').at(-1)!).works[0];
  };
  const info = await ask();
  expect(info.duration).toBe(1);
  expect(info.aspectRatio).toBe('9:16');
  expect(info.publish).toEqual({ ready: true, destination: 'xiaohongshu',
    title: '一条测试标题', body: '正文\n\n#测试', tags: ['测试', '拾帧'] });
  stores.works.update(w.id, item => ({ ...item, preparedVersion: undefined }));
  expect((await ask()).publish.ready).toBe(false);
});

test('uncertain retry cannot change recipient, snapshot, or private visibility', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork(), a = account('douyin'), b = account('xiaohongshu');
  const url = '/api/works/' + work.id;
  const { snapshot } = await (await api(url + '/publish')).json();
  bridge.next = 'timeout';
  requestPublish(work.id, 1, [a.id], { visibility:'private', snapshot });
  await waitForPublishes();
  const retry = { retryUncertain:true, snapshot, visibility:'private' as const };
  expect(() => requestPublish(work.id,1,[b.id], {...retry,visibility:'public'})).toThrow('重新确认');
  expect(() => requestPublish(work.id,1,[a.id], {...retry,visibility:'public'})).toThrow('重新确认');
  expect(() => requestPublish(work.id,1,[a.id], {...retry,snapshot:'other'})).toThrow('重新');
  expect(bridge.calls).toHaveLength(1);
  requestPublish(work.id,1,[a.id],retry);
  await waitForPublishes();
  expect(bridge.calls.map(p=>p.visibility)).toEqual(['private','private']);
});

test('automatic retry remains a finalize operation even with a different manual selection', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork(), a = account('douyin');
  account('xiaohongshu');
  updateProject(work.projectId,{settings:{ autoPublishAccounts:[a.id] }});
  const url = '/api/works/' + work.id;
  const { snapshot } = await (await api(url + '/publish')).json();
  const confirm = (retryUncertain:boolean) => api(url + '/finalize',{method:'POST',
    body: JSON.stringify({confirmed:true,versionN:1,snapshot,retryUncertain})});
  bridge.next = 'timeout';
  expect((await confirm(false)).ok).toBe(true);
  await waitForPublishes();
  expect((await confirm(false)).status).toBe(409);
  expect(() => requestPublish(work.id,1,[a.id],{retryUncertain:true,snapshot})).toThrow('重新确认');
  expect((await confirm(true)).ok).toBe(true);
  await waitForPublishes();
  expect(bridge.calls.map(p=>p.platform)).toEqual(['douyin','douyin']);
});

test('partial batch retry checks the full original selection and publishes only the uncertain recipient', async () => {
  const bridge = fakeBridge();
  setPublishBridgeForTest(bridge);
  const work = formalWork(), a = account('xiaohongshu'), b = account('douyin');
  const { snapshot } = await (await api('/api/works/' + work.id + '/publish')).json();
  const ids = [b.id, a.id];
  bridge.next = 'timeout';
  requestPublish(work.id,1,ids,{snapshot});
  await waitForPublishes();
  const retry = {snapshot,retryUncertain:true};
  expect(() => requestPublish(work.id,1,[b.id],retry)).toThrow('重新确认');
  expect(() => requestPublish(work.id,1,ids,{...retry,snapshot:'changed'})).toThrow();
  expect(() => requestPublish(work.id,1,ids)).toThrow('不确定');
  expect(requestPublish(work.id,1,ids,retry).publications.map(p=>p.accountId)).toEqual([b.id]);
  await waitForPublishes();
  expect(bridge.calls.filter(p=>p.platform==='xiaohongshu')).toHaveLength(1);
  expect(bridge.calls.filter(p=>p.platform==='douyin')).toHaveLength(2);
});
