import type { Job, Work } from '../../../server/types';
import { videoProgress, type VideoProgress } from '../work/videoProgress';

const priority = { running: 0, queued: 1, interrupted: 2, failed: 2, done: 3, cancelled: 4 };

export function videoActivity(jobs: Job[], works: Pick<Work, 'id' | 'title' | 'projectId' | 'currentVersion'>[], now: number) {
  return jobs.flatMap(job => {
    if (job.kind !== 'produce' && job.kind !== 'revise') return [];
    if (job.status === 'cancelled') return [];
    const work = works.find(w => w.id === job.workId);
    if (!work) return [];
    const active = job.status === 'running' || job.status === 'queued';
    if (!active && job.status !== 'interrupted' && (!job.finishedAt || now - Date.parse(job.finishedAt) >= 5 * 60_000)) return [];
    const progress: VideoProgress | undefined = job.videoAction ? videoProgress(undefined, job, !!work.currentVersion) : undefined;
    const stage = job.log.findLast(line => /^(正在配音|渲染成片|转写口播)/.test(line));
    let title: string, detail: string;
    if (job.status === 'interrupted') [title, detail] = ['制作被中断', '可重新制作'];
    else if (job.status === 'done') [title, detail] = job.log.at(-1) === '已回复' ? ['助手已回复', '查看对话'] : ['视频制作完成', '查看新版本'];
    else if (job.status === 'failed') [title, detail] = ['制作中断', '查看原因'];
    else if (job.status === 'queued') [title, detail] = ['等待制作', '在 Mac 上排队'];
    else if (job.stage) [title, detail] = [progress?.title ?? '正在制作视频', job.stage.label];
    else if (progress) [title, detail] = [progress.title, progress.detail];
    else [title, detail] = ['正在制作视频', stage ?? (job.kind === 'revise' ? '调整画面与剪辑' : '正在剪辑')];
    return [{ work, job, title, detail, active, progress }];
  }).sort((a, b) => priority[a.job.status] - priority[b.job.status] ||
    (b.job.finishedAt ?? b.job.createdAt).localeCompare(a.job.finishedAt ?? a.job.createdAt));
}
