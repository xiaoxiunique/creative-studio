import { Disclosure } from '../components/Disclosure';
import { Button } from '../components/ui/button';
import { AssistantText } from '../work/AssistantText';
import { Sheet } from '../shell/Sheet';
import { useEffect, useState } from 'react';
import type { ConversationTurn, Version, Work } from '../../../server/types';
import { api, fileUrl } from '../api';
import { changes, fmt, maker, when } from '../meta';
import { go, useStudio } from '../store';
import { timeline } from '../work/timeline';
import type { Package } from '../work/Publish';
import { MaterialPreview } from './Materials';
import './production.css';

function CaptionChanges({ work, version }: { work: Work; version: Version }) {
  const parent = work.versions.find(v => v.n === version.parent);
  if (!parent) return null;
  return timeline(version.edit.segments).map((shot, i) => {
    const before = parent.edit.segments.find(x => x.id === shot.id);
    if (!before || before.caption === shot.caption) return null;
    return <button key={shot.id} className="process-row"
      onClick={() => go('#/works/' + work.id + '?v=' + version.n + '&t=' + shot.at)}>
      <time>{fmt(shot.at)}</time>
      <span><small>第 {i + 1} 段 · 内容</small><del>{before.caption || '无字幕'}</del>{shot.caption || '无字幕'}</span>›
    </button>;
  });
}

function Delivery({ work }: { work: Work }) {
  const [pack, setPack] = useState<Package>();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api.get<Package>('/api/works/' + work.id + '/publish').then(data => {
      if (cancelled) return;
      if (!data.videoUrl.endsWith('/' + work.currentVersion + '/video')) setError('版本已变化，请重新打开作品');
      else setPack(data);
    }).catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [work.id, work.currentVersion]);
  if (!pack) return <p>{error || '正在读取发布包…'}</p>;
  return <div className="delivery"><img src={fileUrl(pack.coverUrl)} alt="封面" />
    <div><b>{pack.title}</b><p>{pack.body}</p><small>{pack.tags.map(t => '#' + t).join(' ')}</small></div></div>;
}

export function CreationRecord({ film, version, pause }: { film: Work; version?: Version; pause?(): void }) {
  const s = useStudio();
  const [open, setOpen] = useState(false);
  const { toast } = s;
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    api.get<{ turns: ConversationTurn[] }>('/api/works/' + film.id + '/conversation')
      .then(r => { if (current) setTurns(r.turns); }).catch(() => toast('未能读取对话记录'));
    return () => { current = false; };
  }, [open, film.id, toast]);
  const topic = s.topics.find(t => t.id === film.topicId);
  const v = version;
  const shots = timeline(v?.edit.segments ?? []);
  const ready = v && film.preparedVersion === v.n;
  const used = new Set([...(topic?.materialIds ?? []), ...(v?.materialIds ?? v?.motion?.images ?? film.materialIds ?? []), ...shots.flatMap(x => x.original ? [x.original.materialId] : x.overlays.map(o => o.materialId))]);
  const media = s.materials.filter(m => m.projectId === film.projectId && used.has(m.id));
  const link = '#/works/' + film.id;
  return <>
    <Button variant="outline" size="sm" onClick={() => { pause?.(); setOpen(true); }}>创作记录</Button>
    {open && <Sheet label="创作记录" onClose={() => setOpen(false)}><div className="production">
      <header><h2>创作记录</h2><Button variant="outline" size="sm" onClick={() => setOpen(false)}>关闭</Button></header>
      <article onClick={e => {
        if ((e.target as Element).closest('.process-row, .process-media button')) setOpen(false);
      }}>
        {topic && topic.title !== film.title && <section><h3>最初的想法</h3><p>{topic.title}</p></section>}
        {media.length > 0 && <section><h3>引用素材 · {media.length}</h3>
          <div className="process-media">{media.map(m => <button key={m.id} onClick={() => go('#/lib?focus=' + m.id)}>
            <MaterialPreview m={m} /><small>{when(m.capturedAt)}</small></button>)}</div>
        </section>}
        <section><h3>创作需求 <small>{when(film.createdAt)}</small></h3><p>{film.script}</p></section>
        {turns.map((t, i) => t.steps?.length ? <section key={i}><Disclosure title={(t.versionN ? 'v' + t.versionN : '制作步骤') + ' · ' + t.message}>
          {t.steps.map((line, j) => line.startsWith('preview:')
            ? <img key={j} width="240" alt="预览帧" src={fileUrl('/api/works/' + film.id + '/previews/' + line.slice(8))} />
            : <AssistantText key={j} text={line} />)}
        </Disclosure></section> : null)}
        {v && <section><h3>成片 v{v.n} · {shots.length} 段 <small>点片段定位画面</small></h3>
          {v.motion?.concept && <p>创意：{v.motion.concept}</p>}
          {v.motion && <p>{v.note} · {v.motion.report.join(' · ')}</p>}
          {shots.map((x, i) => <div key={x.id}><button className="process-row" onClick={() => go(link + '?v=' + v.n + '&t=' + x.at)}>
            <time>{fmt(x.at)}</time><span>{x.original && x.original.sentence == null ? '片头原始素材' : x.caption || '无字幕'}<small>{maker(x.by)} · {v.motion ? v.motion.visuals[i] : x.overlays.length ? x.overlays.map(o => o.layout === 'pip' ? '画中画' : '全屏素材').join('、') : '成片画面'}</small></span>›</button>
          </div>)}
        </section>}
        {v && <section><h3>修改记录</h3>{[...film.versions].reverse().map(x => <div key={x.n}>
          <button className="process-row" onClick={() => go(link + '?v=' + x.n)}><time>v{x.n}</time><span>{x.note}<small>{when(x.createdAt)} · {maker(x.by)}{x.parent ? ' · ' + changes(x) : ''}</small></span>›</button>
          <CaptionChanges work={film} version={x} />
          {film.comments.filter(c => c.versionN === x.n).map(c => <button className="process-row" key={c.id} onClick={() => go(link + '?v=' + x.n + '&t=' + c.atSec)}><time>{fmt(c.atSec)}</time><span>批注：{c.text}</span>›</button>)}
        </div>)}</section>}
        {ready && <section><h3>发布包 · v{v.n}</h3><Delivery key={film.id + v.n} work={film} /></section>}
      </article>
    </div></Sheet>}
  </>;
}
