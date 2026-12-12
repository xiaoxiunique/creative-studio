import { extractJson } from './agents/json';
import type { AgentAdapter } from './agents/types';
import { newId } from './ids';
import { stores } from './store';
import type { Project, ProjectSettings, ProjectType } from './types';
import { PROJECT_TYPES } from './types';
import { planProjectPrompt } from './production/prompts';

export function defaultSettings(type: ProjectType): ProjectSettings {
  const base: ProjectSettings = {
    goal: '', audience: '', avoid: [], sources: [], triggers: [{ kind: 'manual' }],
    production: { agent: 'claude' }, review: '发布前我确认', destination: 'xiaohongshu',
  };
  switch (type) {
    case 'personal-ip': return { ...base, triggers: [{ kind: 'manual' }, { kind: 'material' }] };
    case 'hot-news': return { ...base, triggers: [{ kind: 'schedule', cron: '0 */2 * * *' }] };
    case 'media': return { ...base, triggers: [{ kind: 'schedule', cron: '0 9 * * *' }] };
    case 'ad': return { ...base, destination: 'export' };
  }
}

export function createProject(input: { name: string; type: ProjectType; settings?: Partial<ProjectSettings> }): Project {
  if (!PROJECT_TYPES.includes(input.type)) throw new Error(`不认识的项目类型：${input.type}`);
  return stores.projects.put({
    id: newId('prj'), name: input.name, type: input.type,
    settings: { ...defaultSettings(input.type), ...clean(input.settings) },
    createdAt: new Date().toISOString(),
  });
}

export function updateProject(id: string, patch: { name?: string; settings?: Partial<ProjectSettings> }): Project {
  return stores.projects.update(id, (p) => ({
    ...p, name: patch.name ?? p.name, settings: { ...p.settings, ...clean(patch.settings) },
  }));
}

export async function planProject(sentence: string, agent: AgentAdapter): Promise<Project> {
  const raw = extractJson<{ name?: string; type?: string; settings?: Partial<ProjectSettings> }>(
    await agent.ask(planProjectPrompt(sentence)));
  if (!PROJECT_TYPES.includes(raw.type as ProjectType)) throw new Error(`Agent 给出的项目类型不对：${raw.type}`);
  return createProject({ name: raw.name?.trim() || sentence.slice(0, 12), type: raw.type as ProjectType, settings: raw.settings });
}

/** drop undefined so defaults survive a partial patch */
function clean<T extends object>(o?: Partial<T>): Partial<T> {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
}
