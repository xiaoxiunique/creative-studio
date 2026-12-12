import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Asset, AssetCue, AssetGroup, Work } from '../../../server/types';
import { api, fileUrl } from '../api';
import { fmt, when } from '../meta';
import { go } from '../store';
import { AssetEditor, EditLabel } from './AssetEditor';
import './assets.css';

const icons = {
  timeline: 'M3 5h18v14H3z M8 5v14 M16 5v14 M3 10h5 M3 14h5 M16 10h5 M16 14h5',
  text: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
  image: 'M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M15 8h1',
  audio: 'M4 10v4 M8 6v12 M12 3v18 M16 8v8 M20 10v4',
  video: 'M3 5h18v14H3z M10 9l5 3-5 3z',
};

type Context = { work: Work; version: number; jump(t: number): void; accepted(): void };

function Preview({ item, work, version, jump, accepted }: Context & { item: Asset }) {
  const [editing, edit] = useState<AssetCue | 'voice'>();
  const current = work.currentVersion === version;
  const [failed, setFailed] = useState(false);
  if (editing) return <AssetEditor work={work} version={version} item={item} cue={editing === 'voice' ? undefined : editing}
    back={() => edit(undefined)} accepted={accepted} />;
  const src = item.url && fileUrl(item.url);
  return <div className="asset-preview">
    <div className="asset-title"><h3>{item.title}</h3>
      {item.materialId && <button className="btn ghost xs" onClick={() => go('#/lib?focus=' + item.materialId)}>在素材库查看 ↗</button>}
    </div>
    {item.missing || failed ? <p role="status">{item.missing ? '原文件缺失，仍保留使用记录。' : '预览失败，请检查文件是否可用。'}</p> : src && <>
      {item.kind === 'image' && <img alt={item.title} src={src} onError={() => setFailed(true)} />}
      {item.kind === 'video' && <video controls src={src} onError={() => setFailed(true)} />}
      {item.kind === 'audio' && <audio controls src={src} onError={() => setFailed(true)} />}
    </>}
    {current && !!item.voices?.length && <button className="btn sm" onClick={() => edit('voice')}>更换配音</button>}
    {item.text && <p>{item.text}</p>}
    {item.kind === 'text' && !item.text && !item.missing && <p>没有保存脚本。</p>}
    {!!item.cues?.length && <>
      <small>{item.kind === 'timeline' ? item.cues.length + ' 段' : '入镜 ' + item.cues.length + ' 次'} · 点击定位到审片台</small>
      {item.cues.map((cue, i) => <div className="asset-line" key={i}><button className="asset-cue" onClick={() => jump(cue.previewSec ?? cue.atSec)}>
        <time>{fmt(cue.atSec)}</time><span>{cue.label}{cue.detail && <small>{cue.detail}</small>}</span>›
      </button>
        {current && cue.target && <button className="btn ghost xs" onClick={() => edit(cue)}><EditLabel action={cue.target.action} /></button>}
      </div>)}
    </>}
  </div>;
}

function Contents({ path, ...context }: Context & { path: string }) {
  const [groups, setGroups] = useState<AssetGroup[]>();
  const [error, setError] = useState('');
  const [selected, select] = useState<Asset>();
  useEffect(() => {
    let live = true;
    api.get<AssetGroup[]>(path).then(data => { if (live) setGroups(data); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path]);
  if (!groups) return <p className="asset-loading" role="status">{error || '正在整理作品资产…'}</p>;
  const item = selected ?? groups[0].items[0];
  return <div className="asset-split">
    <nav aria-label="资产分类">{groups.map(group => <section key={group.title}>
      <h4>{group.title}</h4>
      {group.items.map(asset => <button key={asset.title} aria-pressed={asset === item} onClick={() => select(asset)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={icons[asset.kind]} /></svg>
        {asset.title}{asset.missing && <small>缺失</small>}
      </button>)}
    </section>)}</nav>
    <Preview key={item.title} item={item} {...context} />
  </div>;
}

export function WorkAssets({ work, version, pause, seek, reset }: {
  work: Work; version: number; pause(): void; seek?(time: number): void; reset?(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [n, setN] = useState<number>();
  function jump(t: number) {
    dialog.current?.close();
    if (seek && n === version) seek(t);
    else go('#/works/' + work.id + '?v=' + n + '&t=' + t);
  }
  return <>
    <button className="btn ghost sm" onClick={() => {
      pause(); setN(version); dialog.current?.showModal();
    }}>作品资产</button>
    {createPortal(<dialog ref={dialog} className="work-assets" aria-label="作品资产" onClose={() => setN(undefined)}>
      {n != null && <>
        <header><h2>作品资产</h2><span>{work.title}</span>
          <select aria-label="查看版本" value={n} onChange={e => setN(Number(e.target.value))}>
            {work.versions.toReversed().map(v => <option key={v.n} value={v.n}>v{v.n}{work.currentVersion === v.n ? ' 当前' : ''} · {when(v.createdAt)}</option>)}
          </select>
          <button className="btn ghost sm" onClick={() => dialog.current?.close()}>关闭</button>
        </header>
        <Contents key={n} work={work} version={n} accepted={() => { dialog.current?.close(); reset?.(); }} path={'/api/works/' + work.id + '/versions/' + n + '/assets'} jump={jump} />
      </>}
    </dialog>, document.body)}
  </>;
}
