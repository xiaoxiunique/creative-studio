import { useEffect, useState } from 'react';
import type { AgentChoice, Project, ProjectType } from '../../../server/types';
import { api } from '../api';
import { maker } from '../meta';
import type { AgentInfo } from './Settings';

export const NP_EXAMPLES = [
  { label: '记录', text: '把最近拍的日常片段剪在一起，保留现场的声音' },
  { label: '教学', text: '用照片和笔记把步骤讲清楚，方便第一次尝试的人跟着做' },
  { label: '展示', text: '用几张图片展示作品的细节和前后变化' },
  { label: '分享', text: '把旅途中的视频配上我录的声音，分享给家人' },
];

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
