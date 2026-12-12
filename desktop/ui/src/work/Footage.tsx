import { useEffect, useState } from 'react';
import type { FootageResult, Original, Work } from '../../../server/types';
import { api, fileUrl } from '../api';
import { useStudio } from '../store';
import { OriginalLink, Recording } from './Original';

export function Footage({ work, auto, selected, change }: {
  work: Work; auto: boolean; selected: Original[]; change(items: Original[]): void;
}) {
  const { materials } = useStudio();
  const [request, setRequest] = useState(auto ? { query: '' } : undefined);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<FootageResult>();
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState<Original>();
  const { id, script } = work;
  useEffect(() => {
    if (!request) return;
    let active = true;
    api.post<FootageResult>('/api/works/' + id + '/footage', { script, ...request })
      .then(data => { if (active) setResult(data); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [request, id, script]);

  function search() {
    setError('');
    setIndex(0);
    setResult(undefined);
    setRequest({ query: query.trim() });
  }

  if (!request) return <button type="button" className="btn ghost sm" onClick={search}>按脚本找画面</button>;
  if (!result && !error) return <div className="video-message" role="status">
    <span className="spin" />Mac 正在对照脚本查找素材…
  </div>;
  const count = result?.matches.length ?? 0;
  const pick = result?.matches[index];
  const clip = pick?.clip;
  const chosen = selected.find(x => x.materialId === clip?.materialId);
  const sentence = pick?.sentence;
  const replaced = selected.some(x => x.sentence === sentence);
  const full = sentence != null && !replaced && selected.filter(x => x.sentence != null).length >= 12;
  const place = (item: Original) => change([...selected.filter(x =>
    x.sentence !== item.sentence && x.materialId !== item.materialId), item]);
  const note = result?.note && materials.find(m => m.id === result.note?.materialId && m.projectId === work.projectId);
  return <div className="footage">
    {error ? <small role="alert">查找失败：{error}</small> : <>
      {pick && clip ? <>
        <div className="footage-heading"><strong>{sentence == null ? '匹配画面' : '建议配给第 ' + (sentence + 1) + ' 句'}</strong>
          {count > 1 && <button type="button" className="btn ghost xs"
            onClick={() => setIndex((index + 1) % count)}>换一个 · {index + 1}/{count}</button>}
        </div>
        <div className="footage-match">
          {clip.kind === 'image' ? <img src={fileUrl('/api/materials/' + clip.materialId + '/file')} alt="建议使用的原图" />
            : <video muted preload="metadata" src={fileUrl('/api/materials/' + clip.materialId + '/file') + '#t=' + pick.time} />}
          <div><p>{request.query ? '关键词' : '脚本'}「{pick.quote}」</p>
            <small>{clip.kind === 'video' ? '原片 ' + pick.time + ' 秒' : '图片'}{pick.visual ? '中可能有' : '中读到'}「{pick.evidence}」</small></div>
        </div>
        <div className="footage-buttons">
          {clip.kind === 'video' ? <button type="button" className="btn ghost xs" disabled={!chosen && full} onClick={() => setEditing(chosen ?? { ...clip, sentence })}>试看并截取</button>
            : <OriginalLink clip={clip} />}
          {chosen ? <button type="button" className="btn ghost xs" onClick={() => change(selected.filter(x => x.materialId !== clip.materialId))}>已选 · 移除</button>
            : <button type="button" className="btn xs" disabled={full} onClick={() => place({ ...clip, sentence })}>
              {sentence == null ? replaced ? '替换片头' : '用作片头' : replaced ? '替换这句画面' : '配给这句'}</button>}
        </div>
        {sentence != null && !chosen && <small>{full ? '正文已配满 12 份，请先移除一份。' : '跟随这句的时长，保留旁白。选后可改位置。'}</small>}
        {editing && <Recording clip={editing} close={() => setEditing(undefined)}
          save={item => { place(item); setEditing(undefined); }} />}
      </> : <strong>{result?.scanned ? '没找到匹配的画面，可换个关键词或手选。' : '还没有可识别的画面。'}</strong>}
      {note && <details><summary>相关笔记 · {result?.note?.evidence}</summary><p>{note.text}</p></details>}
      <small>本机识别 · 已检查 {result?.scanned} 份素材{result?.skipped ? ' · 跳过 ' + result.skipped + ' 份不可读素材' : ''}（最多 24 份）</small>
    </>}
    <div className="footage-search">
      <input placeholder="物品或画面文字" aria-label="查找画面上的文字" value={query} maxLength={200}
        onChange={e => setQuery(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); search(); }
        }} />
      <button type="button" className="btn ghost xs" onClick={search}>再找</button>
    </div>
  </div>;
}
