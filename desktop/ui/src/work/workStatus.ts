import type { Job, Work } from '../../../server/types';
import { videoProgress } from './videoProgress';

export function workStatus(w: Work, job?: Job): string {
  const progress = videoProgress(undefined, job, !!w.currentVersion);
  if (progress) return progress.title + ' · ' + progress.detail;
  if (job?.status === 'running' || job?.status === 'queued')
    return job.status === 'queued' ? '排队中' : '制作中' + (job.stage ? ' · ' + job.stage.label : '');
  if (job?.status === 'interrupted') return '被中断 · 桌面退出打断了制作';
  if (job?.status === 'cancelled') return '已取消制作';
  if (job?.status === 'failed') return '制作失败 · ' + (job.error || '请重试');
  if (!w.currentVersion) return '待制作 · 继续创作';
  const motion = w.versions.find(v => v.n === w.currentVersion)?.motion;
  if (motion && !motion.passed) return '画面待修正 · v' + w.currentVersion;
  if (motion?.draft) return '历史草稿 · v' + w.currentVersion;
  return w.preparedVersion === w.currentVersion ? '发布包就绪' : '待审片 · v' + w.currentVersion;
}
