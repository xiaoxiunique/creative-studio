import { Alert, AlertDescription } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import type { AgentChoice, Job, Version, Work } from '../../../server/types';
import { api, fileUrl, JobCancelled, videoUrl, waitJob } from '../api';
import { changes, fmt, maker, when } from '../meta';
import { go, jobFor, useStudio } from '../store';
import { WorkAssets } from '../work/WorkAssets';
import { Splice } from '../work/Splice';
import { Compare } from '../work/Compare';
import type { Mention } from '../../../server/reviewMentions';
import { Player } from '../work/Player';
import { VideoStatus } from '../work/VideoForm';
import { videoProgress } from '../work/videoProgress';
import { workStatus } from '../work/workStatus';
import { Publish, type Package } from '../work/Publish';
import { ReviewChat } from '../work/ReviewChat';
import { CoverEditor } from '../work/CoverEditor';
import { SpokenLines } from '../work/SpokenLines';
import { SegmentStrip } from '../work/SegmentStrip';
import { VersionTimeline } from '../work/VersionTimeline';
import { changeRange, indexAt, timeline } from '../work/timeline';
import { CreationChat } from '../work/CreationChat';
import { WorkActions } from '../work/WorkActions';
import { CreationRecord } from './Production';

export function WorkView({ id, t }: { id: string; t?: number }) {
  const s = useStudio();
  const work = s.works.find(w => w.id === id);
  const project = work && work.projectId === s.freeplay?.id ? s.freeplay : s.projects.find(p => p.id === work?.projectId);
  const [selected, select] = useState<number | null>(s.route.version ?? null);
  const [pending, setPending] = useState<{ label: string; action?: string; jobId?: string }>();
  const [error, setError] = useState('');
  const [pack, setPack] = useState<Package | null>(null);
  const job = jobFor(s.jobs, id);
  const running = job?.status === 'running' || job?.status === 'queued';
  const busy = pending?.label || (running ? '处理中…' : '');
  const path = '/api/works/' + id;
  const retry = () => run('重新制作…', () => api.post(path + '/retry', {}), 'chat');
  const version = work?.versions.find(v => v.n === selected) ?? work?.versions.find(v => v.n === work.currentVersion);
  const opened = useRef(false);
  // 从作品卡的「发布包」进来时直接打开（未准备则先整理再打开，与手机端一致）。
  useEffect(() => {
    if (!s.route.publish || opened.current || !work || !version || running) return;
    if (version.motion?.draft || version.motion?.passed === false) return;
    opened.current = true;
    (async () => {
      setPending({ label: '整理视频和文案…', action: 'publish' });
      try {
        if (work.preparedVersion !== version.n) {
          const created = await api.post<Job>(path + '/publish', { versionN: version.n });
          setPending({ label: '整理视频和文案…', action: 'publish', jobId: created.id });
          await waitJob(created.id);
          await s.refresh();
        }
        const pkg = await api.get<Package>(path + '/publish');
        if (pkg.videoUrl !== path + '/versions/' + version.n + '/video') throw new Error('版本已变化，请刷新后重试');
        setPack(pkg);
      } catch (e) {
        if (!(e instanceof JobCancelled)) s.toast((e as Error).message);
      } finally {
        setPending(undefined);
      }
    })();
  }, [s.route.publish, work, version, running, path, s]);
  if (!work || !project) return <div className="page">没有找到作品。<button onClick={() => go('#/works')}>返回作品列表</button></div>;
  const run = async (label: string, task: () => Promise<unknown>, action?: string) => {
    if (busy) return;
    setPending({ label, action }); setError('');
    try {
      await task();
      await s.refresh();
      select(null);
      if (action !== 'publish' && location.hash.startsWith('#/works/' + id + '?')) go('#/works/' + id);
    }
    catch (e) { if (!(e instanceof JobCancelled)) setError((e as Error).message); return false; }
    finally { setPending(undefined); }
    return true;
  };
  const start = async (action: string, data: object) => {
    const job = await api.post<Job>(path + '/' + action, data);
    setPending(prev => prev && { ...prev, jobId: job.id });
    await waitJob(job.id);
  };
  const videoJob = pending?.jobId ? s.jobs[pending.jobId] : job;
  const video = videoProgress(pending?.action, videoJob, !!version, !!pending?.jobId);
  const outcome = !busy && job && ['failed', 'interrupted', 'cancelled'].includes(job.status)
    ? <Alert variant={job.status === 'failed' ? 'destructive' : 'default'}>
      <AlertDescription>
        {workStatus(work, job)} · {when(job.finishedAt ?? job.createdAt)}
        <Button variant="outline" size="xs" onClick={retry}>重新制作</Button>
      </AlertDescription>
    </Alert> : undefined;
  const preview = running && videoJob?.preview
    ? <img className="job-preview" alt="最新预览" src={fileUrl('/api/jobs/' + videoJob.id + '/preview?p=' + encodeURIComponent(videoJob.preview))} />
    : undefined;
  const status = video ? <><VideoStatus progress={video} job={running || pending?.jobId ? videoJob : undefined} />{preview}</>
    : busy ? <p role="status" className="render-status"><span className="spin" />{busy}</p>
    : error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
    : outcome;

  if (!version) return <CreationChat work={work} busy={!!busy} status={status}
    send={data => run('助手处理中…', () => start('chat', data), 'chat')} />;
  if (s.route.cover && version.n === work.currentVersion)
    return <CoverEditor key={version.n} work={work} version={version} time={t} busy={!!busy} />;

  return <section className="view on" id="v-film">
    <Editor key={work.id + ':' + version.n} work={work} version={version} production={project.settings.production}
      time={!s.route.version || s.route.version === version.n ? t : undefined}
      busy={!!busy} status={status} select={n => select(n === work.currentVersion ? null : n)}
      restore={() => run('切换版本…', () => api.post(path + '/current', { versionN: version.n }))}
      revise={(action, data) => run(action === 'splice' ? '正在拼接画面和声音…' : '助手处理中…', () => start(action, { versionN: version.n, ...data }), action)}
      publish={() => run('整理视频和文案…', async () => {
        if (work.preparedVersion !== version.n) await start('publish', { versionN: version.n });
        const pkg = await api.get<Package>(path + '/publish');
        if (pkg.videoUrl !== path + '/versions/' + version.n + '/video') throw new Error('版本已变化，请刷新后重试');
        setPack(pkg);
      }, 'publish')} />
    {pack && <Publish data={pack} close={() => setPack(null)} />}
  </section>;
}

function Editor({ work, version, production, time, busy, status, select, restore, revise, publish }: {
  work: Work; version: Version; production: AgentChoice; time?: number; busy: boolean; status: React.ReactNode;
  select(n: number): void; restore(): void; revise(action: string, data: object): Promise<boolean | undefined>; publish(): void;
}) {
  const { refresh, toast } = useStudio();
  const player = useRef<HTMLVideoElement>(null);
  const cite = useRef<(item: Mention) => void>(null);
  const old = version.n !== work.currentVersion;
  const motion = version.motion;
  const parent = work.versions.find(v => v.n === version.parent);
  const shots = timeline(version.edit.segments);
  const changed = parent ? version.changedSegmentIds : [];
  const start = time ?? (parent && changed.length ? changeRange(timeline(parent.edit.segments), shots, changed).after[0] : 0);
  const [at, setAt] = useState(start);
  const [picking, pick] = useState(false);
  const [compare, setCompare] = useState(false);
  const [editing, rename] = useState(false);
  const [title, setTitle] = useState(work.title);
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const active = indexAt(shots, at);
  const comments = work.comments.filter(c => c.versionN === version.n);
  const seek = (t: number) => {
    const v = player.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(t || 0, v.duration || shots.at(-1)!.until));
    setAt(v.currentTime);
  };
  const saveComment = async () => {
    if (adding || !note.trim()) return;
    setAdding(true);
    try {
      await api.post('/api/works/' + work.id + '/comments', { versionN: version.n, atSec: at, text: note });
      setNote(''); await refresh();
    } catch (e) { toast((e as Error).message); }
    finally { setAdding(false); }
  };
  return <>
    <div className="stage">
      <div className="w-head">
        <button className="pp2" onClick={() => go('#/chat/' + (work.conversationId ?? work.id) + '?focus=' + work.id)}>‹ 返回对话</button><h2>{editing ?
          <form onSubmit={async e => {
            e.preventDefault();
            try { await api.patch('/api/works/' + work.id, { title }); await refresh(); rename(false); }
            catch (err) { toast((err as Error).message); }
          }}>
            <Input autoFocus aria-label="作品标题" value={title} maxLength={64} onChange={e => setTitle(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') rename(false); }} />
            <Button size="xs">保存</Button>
          </form> : <button title="修改作品标题" onClick={() => { setTitle(work.title); rename(true); }}>{work.title} ✎</button>}</h2>
        {!old && <Button variant="outline" size="sm" onClick={() => go('#/works/' + work.id + '?cover&t=' + at)}>封面</Button>}
        <WorkAssets work={work} version={version.n} pause={() => player.current?.pause()} seek={seek} reset={() => select(work.currentVersion!)} />
        <WorkActions work={work} busy={busy} />
        <CreationRecord film={work} version={version} seek={seek} pause={() => player.current?.pause()} />
        {parent && <Button variant="outline" size="sm" onClick={() => { player.current?.pause(); setCompare(true); }}>对比 v{parent.n}</Button>}
        <Button size="sm" disabled={busy || (!old && (motion?.draft || motion?.passed === false))} onClick={() => {
          player.current?.pause();
          if (old) restore();
          else publish();
        }}>{old ? '用这一版' : motion && !motion.passed ? '画面待修正' : motion?.draft ? '历史草稿' : work.preparedVersion === version.n ? '查看发布包' : '准备发布'}</Button>
      </div>
      <VersionTimeline versions={work.versions} selected={version} current={work.currentVersion!} select={select}>
        {!old && version.shotBased && shots.length > 1 && work.versions.some(v => v.n !== version.n && v.shotBased) &&
          <Button variant="outline" size="sm" className="splice-open" disabled={busy} onClick={() => { player.current?.pause(); pick(true); }}>挑段拼版</Button>}
      </VersionTimeline>
      {picking && !old && <Splice work={work} base={version} close={() => pick(false)}
        submit={picks => { pick(false); void revise('splice', { picks }); }} />}
      <div className="revision-info">{old && <b>历史预览 · 只读　</b>}{when(version.createdAt)} · {motion ? version.note : parent ? changes(version) + ' · ' + version.note : '第一版'}</div>
      {!!(version.outsideSegmentIds?.length || version.removedSegments || version.missingTailSeconds) && <div role="alert" className="scope-warning">
        {!!version.outsideBoxSegmentIds?.length && <>第 {shots.flatMap((s,i) => version.outsideBoxSegmentIds?.includes(s.id) ? [i + 1] : []).join('、')} 段框外画面有变化。</>}
        {version.outsideSegmentIds?.some(id => !version.outsideBoxSegmentIds?.includes(id)) && <>引用范围外的第 {shots.flatMap((s,i) => version.outsideSegmentIds?.includes(s.id) && !version.outsideBoxSegmentIds?.includes(s.id) ? [i + 1] : []).join('、')} 段也有变化。</>}
        {!!version.removedSegments && <>比上一版少了 {version.removedSegments} 段。</>}
        {!!version.missingTailSeconds && <>片尾比原片短 {version.missingTailSeconds} 秒。</>}请对比原片再确认。
      </div>}
      {status}
      <div className="screening-area">
        <Player changed={changed} video={player} cite={old || busy ? undefined : m => cite.current?.(m)} src={videoUrl(work.id, version.n)} start={start} shots={shots} time={at} comments={comments} active={active} seek={seek} update={setAt} />
        {compare && parent && <Compare id={work.id} version={version} parent={parent} close={() => setCompare(false)} />}
      </div>
      {!compare && <SpokenLines shot={shots[active]} previous={parent?.edit.segments} />}
      <SegmentStrip unchecked={version.uncheckedSegmentIds ?? (parent && version.materialIds && !version.frameChecked ? shots.map(s => s.id) : [])} shots={shots} active={active} seek={seek} picked={version.pickedFrom} changed={changed} />
    </div>
    <ReviewChat cite={cite} position={() => player.current?.currentTime ?? at} work={work} version={version} active={active} at={at} agent={maker(production)}
      busy={busy} pause={() => player.current?.pause()} seek={seek} revise={revise}>
      <div className="panel">
        <div className="pt">批注 · {comments.length}</div>
        {!old && <form className="comment-form" onSubmit={e => { e.preventDefault(); saveComment(); }}>
          <Input aria-label="批注内容" type="text" value={note} onChange={e => setNote(e.target.value)} placeholder={fmt(at) + '  记下这一刻的想法…'} />
          <Button variant="outline" size="xs" disabled={adding || !note.trim()}>添加</Button>
        </form>}
        {!comments.length && <p className="muted mt-3">{old ? '这一版还没有批注。' : '暂停在想标记的位置，写下批注。添加批注不会改动视频。'}</p>}
        {comments.map(c => <div className="note-row" key={c.id}>
          <button onClick={() => seek(c.atSec)}><b>{fmt(c.atSec)}</b> {c.text}</button>
          {!old && <Button variant="outline" size="xs" onClick={() => {
            seek(c.atSec);
            revise('chat', { message: c.text, at: c.atSec });
          }}>按这条改</Button>}
        </div>)}
      </div>
    </ReviewChat>
  </>;
}
