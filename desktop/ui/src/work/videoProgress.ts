import type { Job } from '../../../server/types';

export function videoProgress(action: string | undefined, job: Pick<Job, 'kind' | 'status' | 'log' | 'videoAction'> | undefined,
  hasVersion: boolean, submitted = false) {
  const active = job?.kind === 'produce' && (job.status === 'queued' || job.status === 'running');
  if (!active && action !== 'chat') return;
  const title = hasVersion ? '正在制作新版' : '正在制作视频';
  const steps = ['整理素材', '制作视频', '检查成片'];
  const detail = active ? job.status === 'queued' ? '在 Mac 上排队' : job.log.at(-1) || '准备中'
    : submitted ? '正在同步状态…' : '正在提交…';
  return { title, steps, step: detail.startsWith('正在整理') ? 0 : steps.findIndex(name => detail.includes(name)), detail };
}

export type VideoProgress = NonNullable<ReturnType<typeof videoProgress>>;
