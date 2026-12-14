import type { Job } from '../../../server/types';

const STEPS = ['写稿', '配音', '配画面', '渲染', '检查'];

export function videoProgress(action: string | undefined, job: Pick<Job, 'kind' | 'status' | 'log' | 'videoAction' | 'stage'> | undefined,
  _hasVersion: boolean, submitted = false) {
  const active = job?.kind === 'produce' && (job.status === 'queued' || job.status === 'running');
  if (!active && action !== 'chat') return;
  if (job?.videoAction === 'splice' || action === 'splice') {
    const detail = job?.log.at(-1) === '正在核对拼接结果' ? '正在核对拼接结果' : '正在拼接画面和声音';
    return { title: '正在拼版', steps: ['拼接画面和声音', '核对改动'], step: detail.includes('核对') ? 1 : 0, detail };
  }
  const waiting = job?.log.findLast(line => /^(等你回复：|你：)/.test(line))?.startsWith('等你回复：');
  const title = waiting ? '等你回复' : job?.status === 'queued' ? '排队中' : '制作中';
  const last = job?.log.at(-1) ?? '';
  const detail = !active ? submitted ? '正在同步状态…' : '正在提交…'
    : job.status === 'queued' ? '在 Mac 上排队' : waiting ? '在对话里继续'
    : job.stage?.label ?? (/^(正在整理 \d+ 份素材|正在检查成片)$/.test(last) ? last : '正在剪辑');
  return { title, steps: STEPS, step: job?.stage?.step ?? 0, detail };
}

export type VideoProgress = NonNullable<ReturnType<typeof videoProgress>>;
