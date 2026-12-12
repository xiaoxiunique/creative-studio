import { useEffect, useState } from 'react';
import type { AgentChoice, Project, ProjectType } from '../../../server/types';
import { api } from '../api';
import { maker } from '../meta';
import type { AgentInfo } from './Settings';

export const NP_EXAMPLES = ['我在做一个 App，想把开发过程讲给同行听，发小红书', '帮我盯着 AI 编程工具的大更新，2 小时内出一条解读', '做个冷知识号，每天 4 条，视频号和抖音', '给新鞋 AERO 01 做一条 30 秒广告，突出鞋底缓震'];

export type Draft = Pick<Project, 'name' | 'type' | 'settings'> & { id?: string; plannedBy?: AgentChoice };
export async function planFromSentence(sentence: string, choice: AgentChoice, type?: ProjectType) {
  const draft = await api.post<Draft>('/api/projects/draft', { sentence, ...choice, type });
  if (!type && choice.model && draft.settings.production.model !== choice.model) {
    throw new Error('本机服务未使用指定模型，请退出并重新启动拾帧。');
  }
  return type ? draft : { ...draft, plannedBy: draft.settings.production };
}

export function planCredit(draft: Draft) {
  const by = draft.plannedBy;
  return by ? `方案由 ${maker(by)}${by.model ? '' : ' / 命令行默认模型'} 生成` : '手动设置 · 未调用模型';
}

export function useAgents() {
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  useEffect(() => { api.get<AgentInfo[]>('/api/agents').then(setAgents).catch(() => setAgents([])); }, []);
  return agents;
}
