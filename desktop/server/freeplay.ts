import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dataFile } from './paths';
import { stores } from './store';
import { preferredAgent } from './agents/registry';
import { AGENT_IDS, type AgentChoice } from './types';
import { HttpError } from './http/router';
import type { Project } from './types';

export function setFreeAgent(choice: AgentChoice) {
  if (!AGENT_IDS.includes(choice?.agent) || (choice.model != null && typeof choice.model !== 'string'))
    throw new HttpError(400, '请选择助手');
  writeFileSync(dataFile('freeplay-agent.json'), JSON.stringify({ agent: choice.agent, model: choice.model }));
}

function freeAgent(): AgentChoice {
  const path = dataFile('freeplay-agent.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { agent: preferredAgent() };
}

// A local namespace, not a projects row. Queued phone uploads must stay with this Mac.
export function freeplay(): Project {
  const file = dataFile('freeplay-id');
  if (!existsSync(file)) writeFileSync(file, 'free_' + crypto.randomUUID(), { flag: 'wx' });
  return {
    id: readFileSync(file, 'utf8'), name: '路人模式', type: 'general', createdAt: '',
    settings: {
      goal: '按这次的需求和素材创作，不预设身份、风格或发布平台。',
      audience: '', avoid: [], sources: [], triggers: [{ kind: 'manual' }],
      production: freeAgent(), review: '由我确认', destination: 'export',
    },
    inspiration: {
      subjects: [
        '一把被遗忘在地铁上的伞', '一家只在凌晨营业的花店', '一条从未发出的语音',
        '一台能打印梦境的旧相机', '一份写给十年后自己的外卖订单', '一个记得所有住户的门铃',
        '一张没有目的地的车票', '一朵不愿下雨的云', '一本被十个人画过线的书',
        '一双走过整座城的旧鞋', '一张正在褪色的全家福', '一封来自海底的辞职信',
        '一座每天挪动一厘米的桥', '一台只卖昨天的自动售货机', '一盏天亮后还亮着的路灯',
        '一段突然消失的通勤时间', '一间能听见隔壁城市的房间', '一颗掉在厨房里的星星',
      ],
      angles: [
        '从结局倒着讲，最后揭开第一个误会。', '让它自己开口，讲一件人类一直没注意到的事。',
        '用一本正经的纪录片口吻，解释一个荒诞的细节。', '用两个陌生人的视角，讲同一分钟里发生的事。',
        '拍成一条寻物启事，最后才说清真正丢了什么。', '把它当成未来博物馆的藏品，给一百年后的人讲解。',
        '从一个很小的声音开始，慢慢揭开它背后的故事。', '像给老朋友留言一样，讲一个温柔的告别。',
      ],
    },
  };
}

export function creativeSpace(id: string) {
  if (!id.startsWith('free_')) return stores.projects.get(id);
  const space = freeplay();
  return space.id === id ? space : undefined;
}
