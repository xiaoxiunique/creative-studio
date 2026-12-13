import { beforeEach, expect, test } from 'bun:test';
import { createProject, planProject } from '../server/projects';
import { stores } from '../server/store';
import { fakeAgent, freshHome } from './helpers';

beforeEach(freshHome);

test('createProject fills defaults', () => {
  const p = createProject({ name: '小红书', type: 'personal-ip' });
  expect(p.settings.destination).toBe('xiaohongshu');
  expect(stores.projects.all().length).toBe(1);
});

test('planProject uses agent json', async () => {
  const agent = fakeAgent({ answer: () => '好的```json\n{"name":"看房日记","type":"personal-ip","settings":{"goal":"每套房一条","avoid":["夸大面积"]}}\n```' });
  const p = await planProject('以后我每天传看房视频', agent);
  expect(p.name).toBe('看房日记');
  expect(p.settings.avoid).toEqual(['夸大面积']);
  expect(p.settings.destination).toBe('xiaohongshu');
});

test('planProject rejects unknown type', async () => {
  const agent = fakeAgent({ answer: () => '{"name":"x","type":"podcast"}' });
  await expect(planProject('做播客', agent)).rejects.toThrow('项目类型');
  expect(stores.projects.all().length).toBe(0);
});

import { updateProject } from '../server/projects';

test('updateProject can change type', () => {
  const p = createProject({ name: 'x', type: 'personal-ip' });
  expect(updateProject(p.id, { type: 'ad' }).type).toBe('ad');
  expect(() => updateProject(p.id, { type: 'podcast' as never })).toThrow('项目类型');
});

test('malformed project data does not break native decoding or overwrite valid settings', async () => {
  const agent = fakeAgent({ answer: () => '{"name":"坏数据","type":"media","settings":{"avoid":"不是数组"}}' });
  await expect(planProject('测试', agent)).rejects.toThrow('项目设置');
  expect(stores.projects.all()).toHaveLength(0);
  const p = createProject({ name: '手动', type: 'media' });
  expect(p.settings.triggers).toEqual([{ kind: 'manual' }]);
  expect(() => updateProject(p.id, { settings: { destination: 'unknown' as never } })).toThrow('项目设置');
  expect(stores.projects.get(p.id)).toEqual(p);
});

test('an unspecified creator stays unclassified without an account, platform or schedule', async () => {
  const agent = fakeAgent({ answer: () => JSON.stringify({ name: '春天', settings: { goal: '把春天的声音配上照片' } }) });
  const project = await planProject('把春天的声音配上照片', agent);
  expect(project.type).toBe('general');
  expect(project.settings).toMatchObject({ sources: [], audience: '', destination: 'export', triggers: [{ kind: 'manual' }] });
  expect(agent.prompts[0]).toContain('general');
});

test('planning never infers destination or ratio from keywords, never enables uploads', async () => {
  const p = await planProject('讲义剪成 16：9，发到 B站', fakeAgent({ answer: () => '{"settings":{"autoPublishAccounts":["a"]}}' }));
  expect(p.settings.destination).toBe('export');
  expect(p.settings.ratio).toBeUndefined();
  const planned = await planProject('不要竖屏，改发到 B 站', fakeAgent({
    answer: () => '{"settings":{"destination":"bilibili","ratio":"16:9"}}',
  }));
  expect(planned.settings).toMatchObject({ destination: 'bilibili', ratio: '16:9' });
  expect(p.settings.autoPublishAccounts).toBeUndefined();
});
