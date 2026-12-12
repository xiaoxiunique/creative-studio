import type { Job } from '../../../server/types';

/** A production job continues on the Mac even if the editor is closed. */
export function videoProgress(action: string | undefined, job: Pick<Job, 'kind' | 'status' | 'log' | 'videoAction'> | undefined,
  hasVersion: boolean, submitted = false) {
  const active = job?.kind === 'produce' && (job.status === 'queued' || job.status === 'running');
  const log = active ? job.log.filter(line => line.startsWith('制作 · ')) : [];
  if (active && job.videoAction) action = job.videoAction;
  const single = action === 'motion-shot';
  if (action === 'asset' && active) {
    const line = log.findLast(l => /制作 · (正在|检查)/.test(l));
    return { title: '正在更新作品', final: false, single, steps: ['修改资产', '合成新版本'],
      step: log.some(l => /合成|渲染|检查/.test(l)) ? 1 : 0,
      detail: job.status === 'queued' ? '在 Mac 上排队' : line?.replace(/^制作 · /, '') ?? '准备素材' };
  }
  if (!single && action !== 'motion' && action !== 'motion-final' && !(active && (hasVersion || log.length))) return;

  const final = action === 'motion-final' || log.includes('制作 · 正在逐帧渲染正式版');
  const title = single ? '正在重做这一镜' : final ? '正在定稿' : hasVersion ? '正在重做全片' : '正在制作视频';
  const steps = single ? ['设计这一镜', '渲染这一镜', '检查成片'] : final ? ['渲染正式版', '检查成片'] : ['设计分镜', '准备画面与声音', '渲染草稿', '检查成片'];
  if (submitted && job?.status === 'cancelled')
    return { title: '已取消制作', final, single, steps, step: -1, detail: '正在返回…' };
  if (submitted && job?.status === 'done')
    return { title, final, single, steps, step: steps.length, detail: '正在载入新版本…' };
  if (!active || job.status === 'queued')
    return { title, final, single, steps, step: -1, detail: active ? '在 Mac 上排队' : submitted ? '正在同步状态…' : '正在提交…' };

  const drawing = log.at(-1)?.match(/^制作 · (正在设计画面 · 已规划 \d+ 镜|正在设计画面 · 已起草 \d+\/\d+ 镜|正在整理 \d+ 镜画面)$/)?.[1];
  const step = log.includes('制作 · 检查画面、文案和读音') ? steps.length - 1
    : log.some(line => line.startsWith('制作 · 正在逐帧渲染')) ? steps.length - 2
    : drawing || log.some(line => line.includes('个镜头，正在准备')) ? 1 : 0;
  const detail = log.at(-1)?.includes('正在修正') ? (step === 0 ? '正在修正分镜' : '正在修正画面')
    : log.at(-1) === '制作 · 检查分镜关键帧' ? '检查分镜关键帧' : drawing ?? steps[step];
  return { title, final, single, steps, step, detail };
}

export type VideoProgress = NonNullable<ReturnType<typeof videoProgress>>;
