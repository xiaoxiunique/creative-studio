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
