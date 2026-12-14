import type { Job } from '../../../server/types';

export function videoProgress(action: string | undefined, job: Pick<Job, 'kind' | 'status' | 'log' | 'videoAction'> | undefined,
  hasVersion: boolean, submitted = false) {
  const active = job?.kind === 'produce' && (job.status === 'queued' || job.status === 'running');
  if (!active && action !== 'chat') return;
  if (job?.videoAction === 'splice' || action === 'splice') {
    const detail = job?.log.at(-1) === '正在核对拼接结果' ? '正在核对拼接结果' : '正在拼接画面和声音';
    return { title: '正在拼版', steps: ['拼接画面和声音', '核对改动'], step: detail.includes('核对') ? 1 : 0, detail };
  }
  const waiting = job?.log.findLast(line => /^(等你回复：|你：)/.test(line))?.startsWith('等你回复：');
  const checking = job?.log.at(-1) === '正在检查成片';
  const title = waiting ? '等你回复' : checking ? hasVersion ? '正在制作新版' : '正在检查成片' : '助手处理中';
  const steps = ['整理素材', '处理要求', '检查成片'];
  const last = job?.log.at(-1);
  const detail = !active ? submitted ? '正在同步状态…' : '正在提交…'
    : job.status === 'queued' ? '在 Mac 上排队' : waiting ? '在对话里继续'
    : checking ? '正在检查成片' : last && /^正在整理 \d+ 份素材$/.test(last) ? last : '正在剪辑';
  return { title, steps, step: detail.startsWith('正在整理') ? 0 : checking ? 2 : 1, detail };
}

export type VideoProgress = NonNullable<ReturnType<typeof videoProgress>>;
