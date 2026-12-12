import type { AgentChoice, ProjectSettings, ProjectType } from '../../../server/types';

type Scenario = {
  id: string; label: string; type: ProjectType; name: string; duration: string; example: string;
  structure: [string, string, string]; starter: string;
} & Pick<ProjectSettings, 'goal' | 'audience' | 'sources' | 'review' | 'destination' | 'avoid'>;

export const templates: Scenario[] = [
  {
    id: 'home', label: '房屋销售', type: 'media', name: '跟我实地看房', duration: '60 秒',
    example: '这套两居，适合一家三口吗？',
    structure: ['从入户视角交代户型和动线', '沿客厅走到卧室，实拍采光和收纳', '说清一个不足，给出适合的家庭类型'],
    starter: '这套房的位置、面积和户型是……实地看下来，最满意的是……要注意的是……',
    goal: '每套房做一条 60 秒带看视频。按参观路线介绍户型、采光和收纳，再讲一个不足和适合的人群。',
    audience: '考虑买房、想先在线上看房的家庭', sources: ['带看视频', '户型图', '房源资料'],
    review: '我核对面积、价格和房源状态后再发布', destination: 'douyin', avoid: ['虚构房源信息', '泄露门牌或客户信息'],
  },
  {
    id: 'creator', label: '个人自媒体', type: 'personal-ip', name: '我的创作手记', duration: '45 秒',
    example: '为什么我把做了两周的功能删了？',
    structure: ['从一个真实的选择或困惑切入', '展示过程画面，说说试过的办法', '讲出自己的判断和下一步打算'],
    starter: '今天我在做……原本打算……后来因为……我改变了主意。',
    goal: '用 45 秒讲一件亲身经历的事。从具体问题出发，展示过程，再用自己的话说出判断和收获。',
    audience: '对我的工作和创作过程感兴趣的同行', sources: ['工作截图', '随手拍', '语音备忘'],
    review: '我确认表达符合自己的观点后再发布', destination: 'xiaohongshu', avoid: ['替我编造经历', '空泛的成功学'],
  },
  {
    id: 'news', label: '时事热点', type: 'hot-news', name: '一分钟看热点', duration: '60 秒',
    example: '新规公布后，哪些人会受影响？',
    structure: ['说明消息来源、时间和核心变化', '对照原文，解释受影响的对象', '区分已知事实和仍待确认的问题'],
    starter: '消息发布于……来源是……原文中最重要的变化是……请解释它对……的影响。',
    goal: '根据我提供的报道和原文，用 60 秒讲清事件、背景和影响。注明消息时间和出处，分开讲事实与观点。',
    audience: '想快速了解事件背景和具体影响的观众', sources: ['公告原文', '报道摘录', '数据图表'],
    review: '我核对出处和关键事实后再发布', destination: 'channels', avoid: ['未经核实的传闻', '把推测说成事实'],
  },
  {
    id: 'product', label: '商品展示', type: 'ad', name: '好物实测', duration: '30 秒',
    example: '通勤耳机，地铁上听得清吗？',
    structure: ['用真实使用场景提出一个问题', '近景展示产品细节和操作过程', '根据实测结果说出优点与限制'],
    starter: '这次展示的产品是……使用场景是……我实际试过的功能和结果是……',
    goal: '围绕一个使用场景做 30 秒商品展示。先提出需求，再实拍一项核心功能，最后说清适用条件。',
    audience: '正在比较同类商品、关注实际使用体验的人', sources: ['产品图', '使用视频', '规格与实测记录'],
    review: '我确认功能演示和参数准确后再发布', destination: 'douyin', avoid: ['虚构测试结果', '夸大功效'],
  },
];

export function templateDraft(template: Scenario | undefined, production: AgentChoice) {
  const settings: ProjectSettings = {
    templateId: template?.id, production, triggers: [{ kind: 'manual' }],
    goal: template?.goal ?? '', audience: template?.audience ?? '', sources: template?.sources ?? [],
    review: template?.review ?? '发布前我确认', destination: template?.destination ?? 'xiaohongshu', avoid: template?.avoid ?? [],
  };
  return { name: template?.name ?? '', type: template?.type ?? 'personal-ip', settings };
}
