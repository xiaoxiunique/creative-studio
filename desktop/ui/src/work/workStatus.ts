import type { Job, Work } from '../../../server/types';
import { videoProgress } from './videoProgress';

export function workStatus(w: Work, job?: Job): string {
  const progress = videoProgress(undefined, job, !!w.currentVersion);
  if (progress) return progress.title + ' · ' + progress.detail;
  if (job?.status === 'running' || job?.status === 'queued') return job.videoAction === 'film' ? '助手处理中' : job.log.findLast(l => /^(制作 · |正在配音|渲染成片|转写口播)/.test(l)) || '制作中';
  if (job?.status === 'failed') return '制作中断 · 查看详情';
  if (!w.currentVersion) return '待制作 · 继续创作';
  const motion = w.versions.find(v => v.n === w.currentVersion)?.motion;
  if (motion && !motion.passed) return '画面待修正 · v' + w.currentVersion;
  if (motion?.draft) return '历史草稿 · v' + w.currentVersion;
  return w.preparedVersion === w.currentVersion ? '发布包就绪' : '待审片 · v' + w.currentVersion;
}
