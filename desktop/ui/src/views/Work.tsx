import { useRef, useState } from 'react';
import type { AgentChoice, Job, Version, Work } from '../../../server/types';
import { api, fileUrl, JobCancelled, newClientId, videoUrl, waitJob } from '../api';
import { changes, fmt, maker, when } from '../meta';
import { go, jobFor, useStudio } from '../store';
import { WorkAssets } from '../work/WorkAssets';
import { Compare } from '../work/Compare';
import type { Mention } from '../../../server/reviewMentions';
import { Player } from '../work/Player';
import { OriginalLink } from '../work/Original';
import { VideoForm, VideoStatus } from '../work/VideoForm';
import { videoProgress } from '../work/videoProgress';
import { Provenance } from '../work/Provenance';
import { Publish, type Package } from '../work/Publish';
import { RevisePanel } from '../work/RevisePanel';
import { ReviewChat } from '../work/ReviewChat';
import { CoverEditor } from '../work/CoverEditor';
import { StyleSheet } from '../work/FilmStyle';
import { SegmentStrip } from '../work/SegmentStrip';
import { VersionTimeline } from '../work/VersionTimeline';
import { changeRange, indexAt, timeline } from '../work/timeline';
import type { FilmOptions } from '../../../server/filmFormat';
import { CreationChat } from '../work/CreationChat';
import { CreationRecord } from './Production';
import { DraftPreview } from '../work/DraftPreview';
import { useAgents } from './projectPlanning';

export function WorkView({ id, t }: { id: string; t?: number }) {
  const s = useStudio();
  const work = s.works.find(w => w.id === id);
  const project = work && work.projectId === s.freeplay?.id ? s.freeplay : s.projects.find(p => p.id === work?.projectId);
  const [selected, select] = useState<number | null>(s.route.version ?? null);
  const [draft, setDraft] = useState<{ original: string; script: string }>();
  const [pending, setPending] = useState<{ label: string; action?: string; jobId?: string }>();
  const [error, setError] = useState('');
  const [pack, setPack] = useState<Package | null>(null);
  const job = jobFor(s.jobs, id);
  const running = job?.status === 'running' || job?.status === 'queued';
  const busy = pending?.label || (running ? '处理中…' : '');
  const failure = error || (!busy && job?.status === 'failed' ? job.error : '');
  const path = '/api/works/' + id;
  if (!work || !project) return <div className="page">没有找到作品。<button onClick={() => go('#/works')}>返回作品列表</button></div>;
  const version = work.versions.find(v => v.n === selected) ?? work.versions.find(v => v.n === work.currentVersion);
  const run = async (label: string, task: () => Promise<unknown>, action?: string) => {
    if (busy) return;
    setPending({ label, action }); setError('');
    try {
      await task();
      await s.refresh();
      select(null);
      if (action === 'motion-shot' && version) s.toast('这一镜已更新，可与 v' + version.n + ' 对比');
      if (action === 'motion' && version) s.toast('全片重做完成，已保留 v' + version.n);
      if (action !== 'publish' && location.hash.startsWith('#/works/' + id + '?')) go('#/works/' + id);
    }
    catch (e) { if (!(e instanceof JobCancelled)) setError((e as Error).message); }
    finally { setPending(undefined); }
  };
  const start = async (action: string, data: object) => {
    const job = data instanceof FormData ? await api.upload<Job>(path + '/' + action, data)
      : await api.post<Job>(path + '/' + action, data);
    setPending(prev => prev && { ...prev, jobId: job.id });
    await waitJob(job.id);
  };
  const progress = running && job.log.at(-1);
  const videoJob = pending?.jobId ? s.jobs[pending.jobId] : job;
  const video = videoProgress(pending?.action, videoJob, !!version, !!pending?.jobId);
  const status = video ? <VideoStatus progress={video} job={running || pending?.jobId ? videoJob : undefined} preview={version?.n} />
    : busy ? <p role="status" className="render-status"><span className="spin" />{progress && !progress.startsWith('{') ? progress : busy}</p>
    : job?.status === 'failed' && job.resumeFrom ? <div className="resume-video">
      <div><strong>上次制作中断</strong>
        <p>{job.resumeFrom === 'review' ? '视频已渲染，接着检查画面和声音。' : '分镜和声音已准备好，无需重新构思或配音。'}</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <button className="btn sm" onClick={() => run('正在恢复制作…', () => start('resume', { jobId: job.id }), 'resume')}>
        {job.resumeFrom === 'review' ? '继续质检' : '继续渲染'}
      </button>
    </div>
    : failure && <p className="render-status failed" role="alert">{failure}</p>;
  const making = (videoJob?.videoAction === 'motion' && running && !s.route.version) || pending?.action === 'motion';
  const make = (data: object) => run('正在设计分镜…', () => start('motion', data), 'motion');
  const scriptTools = (options?: FilmOptions) => <>
    <div className="panel"><div className="pt">视频脚本
      {draft ? <><button disabled={!!busy} className="r btn ghost xs" onClick={() => setDraft(undefined)}>取消</button>
        <button className="btn xs" disabled={!!busy || !draft.script.trim()} onClick={() => run('正在保存…', async () => {
          await api.post(path + '/script', draft); setDraft(undefined);
        })}>保存脚本</button></> : !work.takeFile && <button className="r btn ghost xs" disabled={!!busy}
          onClick={() => setDraft({ original: work.script, script: work.script })}>编辑</button>}
      {!draft && <button className="btn ghost xs" onClick={async () => {
      await navigator.clipboard.writeText(work.script); s.toast('脚本已复制');
    }}>复制</button>}</div>
      {draft ? <textarea className="copy-text" autoFocus aria-label="编辑视频脚本" maxLength={2000} rows={8} value={draft.script}
        onChange={e => setDraft({ ...draft, script: e.target.value })} disabled={!!busy} />
        : <p className="copy-text">{work.script}</p>}
      <div hidden={!!draft}>
        <VideoForm options={options} key={work.id + work.script + options?.voice + options?.direction} work={work} production={project.settings.production} busy={!!busy} generating={!!video}
          start={make} />
      </div>
    </div>
    {!options && status}
    {!draft && !busy && <label className="upl">{work.takeFile ? '重新上传口播视频' : '录好了口播？上传视频让助手剪辑 ›'}
          <input type="file" accept="video/*" onChange={e => {
            const file = e.target.files?.[0];
            if (!file) return;
            e.target.value = '';
            const form = new FormData(); form.set('clientId', newClientId()); form.set('file', file);
            run('正在制作第一版…', () => start('take', form));
          }} /></label>}
  </>;
  if (!version && work.creation && !work.takeFile) return <CreationChat work={work} busy={!!busy} making={making}
    job={videoJob} status={status} start={make} advanced={scriptTools} />;
  if (making && !draft && !(work.creation && version && !version.parent && !running)) return <section className="view on"><div className="page"><div className="making">
    <nav><button className="muted" onClick={() => go('#/works')}>‹ 作品库</button>
      <CreationRecord film={work} version={version} /></nav>
    <h2>{work.title}</h2>
    {status}
    <DraftPreview key={videoJob?.id} job={videoJob} script={work.script} />
  </div></div></section>;
  if (!version) return <section className="view on"><div className="page"><div className="script-page">
    <nav><button className="muted" onClick={() => go('#/ws')}>‹ 回到创作空间</button>　<CreationRecord film={work} /></nav>
    <h2>{work.title}</h2>
    {scriptTools()}
  </div></div></section>;

  if (s.route.cover && version.n === work.currentVersion)
    return <CoverEditor key={version.n} work={work} version={version} time={t} busy={!!busy} />;

  return <section className="view on" id="v-film">
    <Editor key={work.id + ':' + version.n} work={work} version={version} production={project.settings.production}
      time={!s.route.version || s.route.version === version.n ? t : undefined}
      busy={!!busy} status={status} generating={!!video && !video.final && !video.single && videoJob?.videoAction !== 'asset'} select={n => select(n === work.currentVersion ? null : n)}
      restore={() => run('切换版本…', () => api.post(path + '/current', { versionN: version.n }))}
      revise={(action, data) => run(action === 'style' ? '正在替换全片风格…' : '正在重做…', () => start(action, { versionN: version.n, ...data }), action)}
      publish={() => run('整理视频和文案…', async () => {
        if (work.preparedVersion !== version.n) await start('publish', { versionN: version.n });
        const pkg = await api.get<Package>(path + '/publish');
        if (pkg.videoUrl !== path + '/versions/' + version.n + '/video') throw new Error('版本已变化，请刷新后重试');
        setPack(pkg);
      }, 'publish')} />
    {pack && <Publish data={pack} close={() => setPack(null)} />}
  </section>;
}

function Editor({ work, version, production, time, busy, status, generating, select, restore, revise, publish }: {
  work: Work; version: Version; production: AgentChoice; time?: number; busy: boolean; status: React.ReactNode; generating: boolean;
  select(n: number): void; restore(): void; revise(action: string, data: object): Promise<void>; publish(): void;
}) {
  const { refresh, toast } = useStudio();
  const agents = useAgents();
  const player = useRef<HTMLVideoElement>(null);
  const cite = useRef<(item: Mention) => void>(null);
  const old = version.n !== work.currentVersion;
  const motion = version.motion;
  const [whole, setWhole] = useState(false);
  const [instructions, setInstructions] = useState<Record<string, string>>({});
  const [referenceFrame, setReferenceFrame] = useState<number>();
  const [captionLocks, setCaptionLocks] = useState<Record<string, boolean>>({});
  const showWhole = whole || generating;
  const parent = work.versions.find(v => v.n === version.parent);
  const shots = timeline(version.edit.segments);
  const start = time ?? (parent ? changeRange(timeline(parent.edit.segments), shots, version.changedSegmentIds).after[0] : 0);
  const [at, setAt] = useState(start);
  const [choice, setChoice] = useState(production);
  const [styling, setStyling] = useState(false);
  const [compare, setCompare] = useState(false);
  const [editing, setEditing] = useState<{ id: string; label: string }>();
  const [note, setNote] = useState('');
  const [apply, setApply] = useState('');
  const [adding, setAdding] = useState(false);
  const active = indexAt(shots, at);
  const shot = shots[active];
  const pinFrame = () => {
    player.current?.pause();
    const position = player.current?.currentTime ?? at;
    setAt(position);
    setReferenceFrame(Math.min(Math.floor((position + .001) * 30), Math.round(shots.at(-1)!.until * 30) - 1));
  };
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
  const submit = async (action: string, data: object) => {
    player.current?.pause();
    setEditing({ id: shot.id, label: action === 'manual' ? '手动' : maker(motion ? production : choice) });
    try { await revise(action, data); } finally { setEditing(undefined); }
  };
  const instruction = instructions[shot.id] ?? '';
  const lockCaptions = motion?.separateCaptions ? (captionLocks[shot.id] ?? true) : undefined;
  const suggestions = referenceFrame === undefined
    ? ['突出主体', '减少画面元素', lockCaptions ? '简化背景' : '放大字幕']
    : ['参考配色', '参考构图', '参考留白'];
  const update = (text: string) => setInstructions(prev => ({ ...prev, [shot.id]: text }));
  const applied = comments.find(c => c.id === apply && indexAt(shots, c.atSec) === active);
  return <>
    <div className="stage">
      <div className="w-head">
        <button className="pp2" onClick={() => go('#/works')}>‹ 作品</button><h2>{work.title}</h2><span className="sp" />
        {!old && <button className="btn ghost sm" onClick={() => go('#/works/' + work.id + '?cover&t=' + at)}>封面</button>}
        <WorkAssets work={work} version={version.n} pause={() => player.current?.pause()} seek={seek} reset={() => select(work.currentVersion!)} />
        <CreationRecord film={work} version={version} pause={() => player.current?.pause()} />
        {parent && <button className="btn ghost sm" onClick={() => { player.current?.pause(); setCompare(true); }}>对比 v{parent.n}</button>}
        <button className="btn sm" disabled={busy || (!old && motion?.passed === false)} onClick={() => {
          player.current?.pause();
          if (old) restore();
          else if (motion?.draft) revise('motion-final', {});
          else publish();
        }}>{old ? '用这一版' : motion && !motion.passed ? '画面待修正' : motion?.draft ? '确认定稿' : work.preparedVersion === version.n ? '查看发布包' : '准备发布'}</button>
      </div>
      <VersionTimeline versions={work.versions} selected={version} current={work.currentVersion!} select={select} />
      <div className="revision-info">{old && <b>历史预览 · 只读　</b>}{when(version.createdAt)} · {motion ? version.note : parent ? changes(version) + ' · ' + version.note : '第一版'}</div>
      {status}
      <div className="screening-area">
        <Player video={player} cite={old || busy ? undefined : m => cite.current?.(m)} src={videoUrl(work.id, version.n)} start={start} shots={shots} time={at} comments={comments} active={active} seek={seek} update={setAt} />
        {compare && parent && <Compare id={work.id} version={version} parent={parent} close={() => setCompare(false)} />}
      </div>
      <SegmentStrip shots={shots} active={active} seek={seek} changed={parent ? version.changedSegmentIds : []} editing={editing} />
    </div>
    <ReviewChat cite={cite} position={() => player.current?.currentTime ?? at} work={work} version={version} active={active} at={at} agent={maker(production)}
      busy={busy} pause={() => player.current?.pause()} seek={seek} revise={revise}>
      {motion && <div className="panel motion-review">
        <div className="pt">第 {active + 1} 镜 · {motion.draft ? '草稿' : '正式版'}</div>
        <p>{motion.visuals[active]}</p>
        {shot.caption && <div className="quote">{shot.caption}</div>}
        {shot.original && <OriginalLink clip={shot.original} pause={() => player.current?.pause()} />}
        <p>{motion.report.join(' · ')}</p>
      </div>}
      {!old && !motion && <button className="look-open" disabled={busy} onClick={() => { player.current?.pause(); setStyling(true); }}>
        <i />全片风格<span>{version.edit.style?.name ?? '原始风格'}　›</span>
      </button>}
      {styling && !old && <StyleSheet id={work.id} version={version} index={active} agent={maker(production)}
        close={() => setStyling(false)} apply={style => { setStyling(false); revise('style', { style }); }} />}
      {!motion && <Provenance shot={shot} index={active} />}
      {!old && <fieldset className="panel edit-fields" disabled={busy}>
        <div className="revise-scope" role="group" aria-label="修改范围">
          <button aria-pressed={!showWhole} onClick={() => setWhole(false)}>{motion ? '这一镜' : '这一段'}</button>
          <button aria-pressed={showWhole} onClick={() => setWhole(true)}>全片</button>
        </div>
        {motion && !showWhole && <div className="frame-ref">
          {referenceFrame === undefined
            ? <button className="btn ghost xs" onClick={pinFrame}>＋ 引用当前画面</button>
            : <>
              <button className="frame-link" onClick={() => seek(referenceFrame / 30)} title="回看参考画面">
                <img src={fileUrl('/api/works/' + work.id + '/versions/' + version.n + '/frames/' + referenceFrame)} alt="参考帧" />
                <span>参考第 {indexAt(shots, referenceFrame / 30 + .001) + 1} 镜 · {(referenceFrame / 30).toFixed(2)} 秒
                  <small>切换镜头仍保留参考</small></span>
              </button>
              <button className="btn ghost xs" onClick={() => setReferenceFrame(undefined)}>移除</button>
            </>}
        </div>}
        {motion && !showWhole && (shot.original
          ? <p className="pd">这是指定的原始素材。要替换它，请在「全片」里调整。</p>
          : <>
            <div className="pt">第 {active + 1} 镜的画面怎么改？</div>
            <p className="pd">保留时长、台词和声音，其他镜头不变。</p>
            {lockCaptions === undefined
              ? <p className="pd">旧版字幕已和画面合并，重做可能改变字幕样式。</p>
              : <div className="caption-lock">
                <label>锁定字幕样式<input type="checkbox" role="switch" checked={lockCaptions}
                  onChange={e => setCaptionLocks({ ...captionLocks, [shot.id]: e.target.checked })} /></label>
                <small>{lockCaptions ? '沿用原来的字体、颜色、位置和动效。' : '可以调整这一镜的字幕样式，台词不变。'}</small>
              </div>}
            <div className="fb-chips">{suggestions.map(chip =>
              <button key={chip} className={instruction === chip ? 'on' : ''} onClick={() => update(chip)}>{chip}</button>)}</div>
            <textarea aria-label="这一镜的修改意见" placeholder={referenceFrame === undefined ? '比如：放大关键数字，淡化背景' : '比如：沿用参考图的配色和留白，保留这一镜的主体'} maxLength={800}
              value={instruction} onChange={e => update(e.target.value)} />
            <p className="pd">交给 {maker(production)} · 另存为新版</p>
            <button className="btn sm go2" disabled={!instruction.trim()}
              onClick={() => submit('motion-shot', { segmentId: shot.id, instruction: instruction.trim(), lockCaptions, referenceFrame })}>{referenceFrame === undefined ? '只改这一镜' : '参考画面改第 ' + (active + 1) + ' 镜'}</button>
          </>)}
        {!motion && <div hidden={showWhole}>
          <RevisePanel key={shot.id + ':' + applied?.id} shot={shot} agents={agents} choice={choice} setChoice={setChoice}
            initial={applied?.text ?? ''}
            manual={patch => submit('manual', { segments: [patch] })}
            revise={instruction => submit('revise', { instruction, segmentIds: [shot.id], agent: choice })} />
        </div>}
        <div hidden={!showWhole}>
          <VideoForm key={motion ? apply : 'whole'} work={work} version={version} production={production}
            suggestion={motion && comments.find(c => c.id === apply && shots[indexAt(shots, c.atSec)].original)?.text} busy={busy} generating={generating}
            start={data => { player.current?.pause(); revise('motion', data); }} />
        </div>
      </fieldset>}
      <div className="panel">
        <div className="pt">批注 · {comments.length}</div>
        {!old && <form className="comment-form" onSubmit={e => { e.preventDefault(); saveComment(); }}>
          <input type="text" value={note} onChange={e => setNote(e.target.value)} placeholder={fmt(at) + '  记下这一刻的想法…'} />
          <button className="btn ghost xs" disabled={adding || !note.trim()}>添加</button>
        </form>}
        {comments.map(c => <div className="note-row" key={c.id}>
          <button onClick={() => seek(c.atSec)}><b>{fmt(c.atSec)}</b> {c.text}</button>
          {!old && <button className="btn ghost xs" onClick={() => {
            const target = shots[indexAt(shots, c.atSec)];
            seek(c.atSec);
            setWhole(!!motion && !!target.original);
            if (motion && !target.original) setInstructions(prev => ({ ...prev, [target.id]: c.text }));
            setApply(c.id);
          }}>按这条改</button>}
        </div>)}
      </div>
    </ReviewChat>
  </>;
}
