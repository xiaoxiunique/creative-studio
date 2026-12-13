import { extractJson } from './agents/json';
import type { AgentAdapter } from './agents/types';
import { newId } from './ids';
import { stores } from './store';
import type { AgentChoice, Project, ProjectSettings, ProjectType } from './types';
import { AGENT_IDS, PROJECT_TYPES } from './types';
import { HttpError } from './http/router';
import { planProjectPrompt } from './production/prompts';

export function defaultSettings(type: ProjectType): ProjectSettings {
  const base: ProjectSettings = {
    goal: '', audience: '', avoid: [], sources: [], triggers: [{ kind: 'manual' }],
    production: { agent: 'claude' }, review: '发布前我确认', destination: 'xiaohongshu',
  };
  switch (type) {
    case 'personal-ip': return { ...base, triggers: [{ kind: 'manual' }, { kind: 'material' }] };
    case 'hot-news':
    case 'media': return base;
    case 'general':
    case 'ad': return { ...base, destination: 'export' };
  }
}

export function createProject(input: { name: string; type: ProjectType; settings?: Partial<ProjectSettings> }): Project {
  if (!PROJECT_TYPES.includes(input.type)) throw new Error(`不认识的项目类型：${input.type}`);
  return stores.projects.put({
    id: newId('prj'), name: input.name, type: input.type,
    settings: checked({ ...defaultSettings(input.type), ...clean(input.settings) }),
    createdAt: new Date().toISOString(),
  });
}

export function updateProject(id: string, patch: { name?: string; type?: ProjectType; settings?: Partial<ProjectSettings> }): Project {
  if (patch.type !== undefined && !PROJECT_TYPES.includes(patch.type)) throw new Error(`不认识的项目类型：${patch.type}`);
  if (patch.name !== undefined && (typeof patch.name !== 'string' || !patch.name.trim()))
    throw new HttpError(400, '请填写项目名');
  return stores.projects.update(id, (p) => ({
    ...p, name: patch.name ?? p.name, type: patch.type ?? p.type, settings: checked({ ...p.settings, ...clean(patch.settings) }),
  }));
}

export async function planProject(sentence: string, agent: AgentAdapter, choice?: AgentChoice): Promise<Project> {
  return createProject(await draftProject(sentence, agent, choice));
}

export async function draftProject(sentence: string, agent: AgentAdapter, choice: AgentChoice = { agent: agent.id }) {
  const raw = extractJson<{ name?: string; type?: string; settings?: Partial<ProjectSettings> }>(
    await agent.ask(planProjectPrompt(sentence), { model: choice.model }));
  const type = (raw.type ?? 'general') as ProjectType;
  if (!PROJECT_TYPES.includes(type)) throw new Error(`Agent 给出的项目类型不对：${raw.type}`);
  const settings = clean(raw.settings);
  delete settings.autoPublishAccounts;
  return { name: raw.name?.trim() || sentence.slice(0, 12), type, settings: checked({ ...defaultSettings(type), ...explicitOutput(sentence), ...settings, production: choice }) };
}

// Fallback for a manual draft or fields the assistant omitted. Leave ambiguous requests to the author.
export function explicitOutput(sentence: string): Partial<ProjectSettings> {
  const settings: Partial<ProjectSettings> = {};
  if (/不要|不发|别发|改为|改成/.test(sentence)) return settings;
  const ratio = sentence.match(/(\d{1,4})\s*[:：]\s*(\d{1,4})/);
  if (ratio && ['16:9','9:16','3:4','4:3','1:1','21:9'].includes(ratio[1] + ':' + ratio[2]))
    settings.ratio = ratio[1] + ':' + ratio[2];
  const platforms: Record<string, ProjectSettings['destination']> = {
    B站: 'bilibili', 哔哩哔哩: 'bilibili', 小红书: 'xiaohongshu', 抖音: 'douyin',
    视频号: 'channels', 微博: 'weibo', 快手: 'kuaishou',
  };
  const platform = sentence.match(/(?:发到|发|投稿到|投到|发布到|上传到)\s*(B站|哔哩哔哩|小红书|抖音|视频号|微博|快手)/i)?.[1];
  if (platform) settings.destination = platforms[platform.toUpperCase()];
  return settings;
}

// Reject invalid model output before either client tries to render the project.
function checked(s: ProjectSettings): ProjectSettings {
  if (![s.goal, s.audience, s.review].every(v => typeof v === 'string')
    || ![s.sources, s.avoid].every(a => Array.isArray(a) && a.every(v => typeof v === 'string'))
    || !['xiaohongshu', 'douyin', 'channels', 'kuaishou', 'weibo', 'bilibili', 'export'].includes(s.destination)
    || (s.autoPublishAccounts !== undefined && (!Array.isArray(s.autoPublishAccounts) || s.autoPublishAccounts.some(id => typeof id !== 'string')))
    || (s.ratio !== undefined && (typeof s.ratio !== 'string' || !/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(s.ratio)))
    || !AGENT_IDS.includes(s.production?.agent)
    || (s.production.model !== undefined && typeof s.production.model !== 'string')
    || !Array.isArray(s.triggers) || !s.triggers.every(t => ['manual', 'material', 'schedule'].includes(t?.kind)
      && (t.cron === undefined || typeof t.cron === 'string'))) {
    throw new HttpError(400, '项目设置格式有误，请检查素材来源、创作要求、助手和发布平台');
  }
  return s;
}

/** drop undefined so defaults survive a partial patch */
function clean<T extends object>(o?: Partial<T>): Partial<T> {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
}
