import { AlertTriangle, Clapperboard, Film, Package, Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { Version, Work } from '../../../../server/types';
import { api, fileUrl } from '../../api';
import { Button } from '../../components/ui/button';
import { changes, fmt, when } from '../../meta';
import { go, jobFor, useStudio } from '../../store';
import { workStatus } from '../../work/workStatus';
import { jobQuestion, workCoverSrc } from './timeline';

const duration = (v?: Version) => v ? v.edit.segments.reduce((total, s) => total + s.src.end - s.src.start, 0) : 0;

const canPublishVersion = (v?: Version) => !!v && !v.motion?.draft && v.motion?.passed !== false;

function versionStageLabel(work: Work, version: Version): string {
  if (version.motion && !version.motion.passed) return '画面待修正';
  if (version.motion?.draft) return '历史草稿';
  return work.preparedVersion === version.n ? '发布包已就绪' : '待审片';
}

/** 统一的作品缩略图：未生成或加载失败时显示柔和胶片占位，不出现破图或纯色块。 */
export function WorkThumb({
  src,
  alt = '',
  durationSec,
  playable = false,
  active = false,
  failed = false,
  size = 'card',
}: {
  src?: string;
  alt?: string;
  durationSec?: number;
  playable?: boolean;
  active?: boolean;
  failed?: boolean;
  size?: 'card' | 'sidebar';
}) {
  const [imgState, setImgState] = useState<{ src?: string; loaded: boolean; broken: boolean }>({ src, loaded: false, broken: false });
  const loaded = imgState.src === src && imgState.loaded;
  const broken = imgState.src === src && imgState.broken;
  const showImage = !!src && !broken;
  const iconSize = size === 'sidebar' ? 13 : 20;
  return <div className={`work-thumb work-thumb-${size}${failed ? ' is-failed' : ''}${active ? ' is-active' : ''}${loaded ? ' has-image' : ''}`}>
    <span className="work-thumb-placeholder" aria-hidden="true">
      {failed ? <AlertTriangle size={iconSize} /> : <Clapperboard size={iconSize} />}
    </span>
    {showImage && <img
      key={src}
      src={src}
      alt={alt}
      onLoad={e => { if (e.currentTarget.naturalWidth > 0) setImgState({ src, loaded: true, broken: false }); }}
      onError={() => setImgState({ src, loaded: false, broken: true })}
    />}
    {playable && loaded && <span className="work-thumb-play" aria-hidden="true"><Play size={12} fill="currentColor" /></span>}
    {durationSec != null && durationSec > 0 && size === 'card' && !active && (
      <span className="work-thumb-duration">{fmt(durationSec)}</span>
    )}
  </div>;
}

/**
 * 作品卡：
 * - inline：首次制作中原地更新阶段/进度/提问，出片后变为成片卡；
 * - static：已有版本且正在改版时，保持展示已出片版本，避免与末尾进度卡重复；
 * - progress：已有版本正在制作新版本时，在对话末尾原地更新的唯一进度卡。
 */
export function WorkCard({ workId, mode = 'inline' }: { workId: string; mode?: 'inline' | 'static' | 'progress' }) {
  const s = useStudio();
  const work = s.works.find(w => w.id === workId);
  if (!work) return <div className="work-card"><WorkThumb /><div className="work-card-main">
    <b>作品正在同步</b><p>稍后会出现在这个对话里。</p></div></div>;
  const job = jobFor(s.jobs, work.id);
  const version = work.versions.find(v => v.n === work.currentVersion);
  const running = job?.status === 'running' || job?.status === 'queued';
  const showLive = mode === 'progress' || (mode === 'inline' && running);
  const question = showLive ? jobQuestion(job) : undefined;
  const failed = mode !== 'static' && !!job && ['failed', 'interrupted', 'cancelled'].includes(job.status);
  const retry = async () => {
    try { await api.post('/api/works/' + work.id + '/retry', {}); await s.refresh(); }
    catch (e) { s.toast((e as Error).message); }
  };
  const nextVersion = (work.versions.at(-1)?.n ?? 0) + 1;
  const thumbSrc = showLive
    ? (job?.preview ? fileUrl('/api/jobs/' + job.id + '/preview?p=' + encodeURIComponent(job.preview)) : undefined)
    : workCoverSrc(work, version, undefined);
  const statusLine = showLive
    ? workStatus(work, job)
    : failed
      ? workStatus(work, job)
      : version
        ? `v${version.n} · ${versionStageLabel(work, version)}`
        : workStatus(work, job);
  const showReview = !!version && mode !== 'progress';
  const showPublish = showReview && canPublishVersion(version) && !running;
  const showRetry = failed;

  return <div className={`work-card${showLive ? ' is-live' : ''}${question ? ' is-waiting' : ''}`}
    id={mode === 'progress' ? 'work-progress-' + work.id : 'work-' + work.id}
    data-work={mode === 'progress' ? undefined : work.id}>
    <WorkThumb
      src={thumbSrc}
      alt={showLive ? '最新预览' : '封面'}
      durationSec={version && !showLive ? duration(version) : undefined}
      playable={showReview && !showLive}
      active={showLive}
      failed={failed && !version}
    />
    <div className="work-card-main">
      <div className="work-card-head">
        <b>{mode === 'progress' ? `正在制作 v${nextVersion} · ${work.title}` : work.title}</b>
      </div>
      <p className={failed ? 'bad' : question ? 'waiting' : ''}>{statusLine}</p>
      {showLive && job?.stage && <div className="film-steps" aria-hidden="true">
        {Array.from({ length: job.stage.total }, (_, i) =>
          <i key={i} className={i < job.stage!.step ? 'done' : i === job.stage!.step ? 'active' : ''} />)}
      </div>}
      {question && <p className="work-card-question">{question}</p>}
      {version && !showLive && <small>{fmt(duration(version))} · {when(version.createdAt)}</small>}
    </div>
    {(showReview || showPublish || showRetry) && <div className="work-card-actions">
      {showReview && <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id)}>
        <Film />审片</Button>}
      {showPublish && <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id + '?publish')}>
        <Package />发布包</Button>}
      {showRetry && <Button size="sm" variant="outline" onClick={retry}>
        <RotateCcw />重新制作</Button>}
    </div>}
  </div>;
}

/** 每出一个新版本，与同轮修改说明成组展示：第几版、改了什么、时长和审片入口。 */
export function VersionCard({ workId, n }: { workId: string; n: number }) {
  const work = useStudio().works.find(w => w.id === workId);
  const version = work?.versions.find(v => v.n === n);
  if (!work || !version) return null;
  const thumbSrc = workCoverSrc(work, version);
  return <div className="version-card" id={`version-${work.id}-${n}`}>
    <WorkThumb src={thumbSrc} alt={`v${n} 封面`} durationSec={duration(version)} playable />
    <div className="version-card-main">
      <b>v{n} · {work.title}</b>
      <p>{changes(version) || '成片已就绪'}</p>
      <small>{fmt(duration(version))} · {when(version.createdAt)}</small>
    </div>
    <div className="work-card-actions">
      <Button size="sm" variant="outline" onClick={() => go('#/works/' + work.id + '?v=' + n)}>
        <Film />审片</Button>
    </div>
  </div>;
}
