import type { AgentId, Material, ProjectType, Maker, Version } from '../../server/types';

export const TYPE_LABEL: Record<ProjectType, string> = { general: '通用创作', 'personal-ip': '个人 IP', 'hot-news': '热点追踪', media: '媒体号', ad: '广告片' };
export const TYPE_BADGE: Record<ProjectType, string> = { general: '通', 'personal-ip': '人', 'hot-news': '热', media: '媒', ad: '广' };
export const platformLabel = (platform: string) => DEST_LABEL[platform] ?? platform;

export const DEST_LABEL: Record<string, string> = {
  xiaohongshu: '小红书', douyin: '抖音', channels: '视频号', kuaishou: '快手', weibo: '微博', bilibili: '哔哩哔哩', export: '导出成片',
};
export const AGENT_NAME: Record<AgentId | 'manual' | 'narration', string> = { claude: 'Claude Code', codex: 'Codex', bp: 'bp', manual: '手动', narration: 'Mac 配音' };

export const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export function attachmentName(m: Pick<Material, 'kind' | 'duration' | 'filename' | 'text'>) {
  if (m.kind === 'note') return m.filename || m.text || '随记';
  if (m.kind === 'link') return m.text || '链接';
  const label = { video: '视频', voice: '语音', photo: '照片', screenshot: '截图' }[m.kind];
  return (m.kind === 'video' || m.kind === 'voice') && m.duration && m.duration > 0 ? label + ' · ' + fmt(m.duration) : label;
}

export const when = (iso: string) => {
  const d = new Date(iso), now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
};
export const maker = (by: Maker) => AGENT_NAME[by.agent] + ('model' in by && by.model ? ' / ' + by.model : '');
export function changes(v: Version) {
  if (v.motion && v.note.startsWith('只改第 ')) return '单镜修改';
  if (v.motion) return v.motion.draft ? '重新设计全片' : '确认定稿';
  if (v.edit.style && v.note.startsWith('全片风格 · ')) return '全部 ' + v.edit.segments.length + ' 段';
  const parts = v.edit.segments.flatMap((s, i) => v.changedSegmentIds.includes(s.id) ? [i + 1] : []);
  if (v.uncheckedSegmentIds?.length) {
    const pending = v.edit.segments.flatMap((s,i) => v.uncheckedSegmentIds!.includes(s.id) ? [i + 1] : []);
    return (parts.length ? '确认改动：第 ' + parts.join('、') + ' 段 · ' : '') + '第 ' + pending.join('、') + ' 段无法核实，请回看';
  }
  if (v.materialIds && v.parent && !v.frameChecked && !v.uncheckedSegmentIds) return '未完整比对 · 请回看全片';
  if (v.materialIds) return parts.length ? '音画比对：第 ' + parts.join('、') + ' 段有变化' : '比对未发现音画变化';
  const kept = v.edit.segments.length - parts.length;
  return (parts.length ? '改了第 ' + parts.join('、') + ' 段' : '删除片段') + (kept ? ' · 其余 ' + kept + ' 段没动' : '');
}

export function firstFrame(v: Version) {
  const first = v.edit.segments[0].src;
  return (first.end - first.start) / 2;
}
