import type { Job, Work } from '../../../server/types';
import { videoProgress } from '../work/videoProgress';

const priority = { running: 0, queued: 1, failed: 2, done: 3, cancelled: 4 };

export function videoActivity(jobs: Job[], works: Pick<Work, 'id' | 'title' | 'projectId' | 'currentVersion'>[], now: number) {
  return jobs.flatMap(job => {
    if (job.kind !== 'produce' && job.kind !== 'revise') return [];
    if (job.status === 'cancelled') return [];
    const active = job.status === 'running' || job.status === 'queued';
    if (!active && (!job.finishedAt || now - Date.parse(job.finishedAt) >= 5 * 60_000)) return [];
    const work = works.find(w => w.id === job.workId);
    if (!work) return [];
    const progress = job.videoAction ? videoProgress(undefined, job, !!work.currentVersion) : undefined;
    const stage = job.log.findLast(line => /^(正在配音|渲染成片|转写口播)/.test(line));
    const [title, detail] = job.status === 'done' ? ['视频制作完成', '查看新版本']
      : job.status === 'failed' ? ['制作中断', job.resumeFrom ? '可继续制作' : '查看原因']
      : job.status === 'queued' ? ['等待制作', '在 Mac 上排队']
      : progress ? [progress.title, progress.detail.replace('正在设计画面 · ', '画面 · ')]
      : ['正在制作视频', stage ?? (job.kind === 'revise' ? '调整画面与剪辑' : '正在剪辑')];
    return [{ work, job, title, detail, active, progress }];
  }).sort((a, b) => priority[a.job.status] - priority[b.job.status] ||
    (b.job.finishedAt ?? b.job.createdAt).localeCompare(a.job.finishedAt ?? a.job.createdAt));
}
