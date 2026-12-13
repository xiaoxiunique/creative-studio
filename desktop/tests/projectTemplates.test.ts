import { beforeEach, expect, test } from 'bun:test';
import { createProject } from '../server/projects';
import { stores } from '../server/store';
import { templateDraft, templates } from '../ui/src/views/projectTemplates';
import { freshHome } from './helpers';

beforeEach(freshHome);
const choice = { agent: 'codex', model: 'test' } as const;

test('previewing a template is read-only; confirmation saves the edited project without scheduling jobs', () => {
  expect(templates.map(t => t.label)).toEqual(['房屋销售', '个人自媒体', '时事热点', '商品展示']);
  const drafts = templates.map(t => templateDraft(t, choice));
  expect(stores.projects.all()).toHaveLength(0);
  drafts.forEach((draft, i) => {
    const t = templates[i];
    const project = createProject({ ...draft, name: '我的' + t.label });
    expect(project.name).toBe('我的' + t.label);
    expect(project.settings).toMatchObject({
      templateId: t.id, goal: t.goal, sources: t.sources, production: choice, triggers: [{ kind: 'manual' }],
    });
  });
});

test('starting from scratch keeps the selected assistant without template content', () => {
  const draft = templateDraft(undefined, choice);
  expect(draft.settings.templateId).toBeUndefined();
  expect(draft).toMatchObject({ name: '', type: 'general', settings: { goal: '', sources: [], destination: 'export', production: choice } });
});
