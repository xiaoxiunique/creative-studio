import { Textarea } from '../components/ui/textarea';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { AssetGroup, Version } from '../../../server/types';
import { frameMs, frameMention, reviewMentions, type Mention } from '../../../server/reviewMentions';
import { api, fileUrl, videoUrl } from '../api';
import { firstFrame, fmt } from '../meta';

const tabs = ['全部', '片段', '素材'];
const icons = { range: '段', region: '框', cover: '封', frame: '帧', material: '图', audio: '声', text: '文', shot: '段' };

function search(text: string) {
  return text.toLowerCase().replace(/\s/g, '').replace(/镜/g, '段')
    .replace(/[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]/g, value => {
      const digit = (c: string) => '零一二三四五六七八九'.indexOf(c);
      const [a, b] = value.split('十');
      return String(b === undefined ? digit(a) : (a ? digit(a) : 1) * 10 + (b ? digit(b) : 0));
    });
}

export function ReviewInput({ workId, version, at, input, draft, change, mentions, select, pending, send }: {
  workId: string; version: Version; at: number; input: RefObject<HTMLTextAreaElement | null>;
  draft: string; change(value: string): void; mentions: Mention[]; select(items: Mention[]): void;
  pending: boolean; send(): void;
}) {
  const [entries, setEntries] = useState<Mention[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState<{ start: number; end: number; text: string }>();
  const [tab, setTab] = useState(0);
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    api.get<AssetGroup[]>('/api/works/' + workId + '/versions/' + version.n + '/assets')
      .then(groups => { if (live) setEntries(reviewMentions(version, groups)); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [workId, version]);

  const duration = version.edit.segments.reduce((sum, s) => sum + (s.src.end - s.src.start), 0);
  const frame = frameMention(frameMs(at, duration));
  const keyword = search(query?.text ?? '');
  const options = query && entries ? [frame, ...entries].filter(r => {
    if (tab === 1 && r.kind !== 'shot') return false;
    if (tab === 2 && (r.kind === 'shot' || r.kind === 'frame')) return false;
    if (mentions.some(m => m.id === r.id)) return false;
    const extra = r.kind === 'shot' ? '片段' : r.kind === 'frame' ? '当前画面' : '素材';
    const number = /^(?:片段|第)?(\d+)段?$/.exec(keyword);
    if (number) return r.kind === 'shot' && r.name === '第' + Number(number[1]) + '段';
    return !keyword || search(r.name + extra + r.detail).includes(keyword);
  }) : [];
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, tab, query, entries]);

  function update(text: string, end: number) {
    change(text);
    select(mentions.filter(m => text.includes('@' + m.name)));
    const found = /(?:^|[^a-zA-Z0-9._-])[@＠]([^\s@＠，。；！？]{0,32})$/.exec(text.slice(0, end));
    setQuery(found ? { start: end - found[1].length - 1, end, text: found[1] } : undefined);
    setIndex(0); setTab(0);
  }
  function focus(pos: number) {
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(pos, pos);
    });
  }
  function addAt() {
    const el = input.current!;
    const start = el.selectionStart;
    const text = draft.slice(0, start) + '@' + draft.slice(el.selectionEnd);
    update(text, start + 1);
    setQuery({ start, end: start + 1, text: '' });
    focus(start + 1);
  }
  function pick(item: Mention) {
    if (!query || mentions.length >= 6) return;
    const token = '@' + item.name + ' ';
    const text = draft.slice(0, query.start) + token + draft.slice(query.end);
    if (text.length > 2000) return;
    change(text); select([...mentions, item]); setQuery(undefined);
    focus(query.start + token.length);
  }
  return <>
    {query && <div className="mention-pop" onMouseDown={e => e.preventDefault()}>
      <div className="mention-tabs">{tabs.map((label, i) =>
        <button type="button" key={label} aria-pressed={tab === i} onClick={() => { setTab(i); setIndex(0); }}>{label}</button>)}
        <small>当前作品 · v{version.n}</small>
      </div>
      {mentions.length >= 6 ? <p>每条消息最多引用 6 项</p> : !options.length ?
        <p>{error || (entries ? '没有匹配的引用，试试“第一段”或“封面”' : '正在读取作品素材…')}</p> :
        <div className="mention-options" id="review-options" ref={list} role="listbox" aria-label="引用本片内容">
          {options.map((item, i) => <button key={item.id} id={'mention-' + i} type="button" role="option"
            aria-selected={index === i} onMouseMove={() => setIndex(i)} onClick={() => pick(item)}>
            {item.url ? <img src={fileUrl(item.url)} alt="" /> : item.kind === 'frame' || item.id === 'poster' ?
              <video muted playsInline preload="metadata" src={videoUrl(workId, version.n) + '#t=' + (item.at ?? firstFrame(version))} /> :
              <i>{item.kind === 'shot' ? item.name.slice(1, -1).padStart(2, '0') : icons[item.kind]}</i>}
            <span><strong>{item.kind === 'frame' ? '当前画面' : item.name}</strong>
              <small>{item.detail || '关联素材'}</small></span>
            {item.at !== undefined && <time>{fmt(item.at)}{item.end !== undefined && '–' + fmt(item.end)}</time>}
          </button>)}
        </div>}
    </div>}
    <div className="mention-chips">
      <button type="button" className="mention-open" disabled={pending || mentions.length >= 6 || draft.length >= 2000}
        aria-label="引用片段或素材" title="引用片段或素材" onMouseDown={e => e.preventDefault()} onClick={addAt}>@</button>
      {mentions.map(item => <button key={item.id} className="review-ref" type="button" aria-pressed="true"
        title={'移除 @' + item.name} disabled={pending} onClick={() => {
          change(draft.replaceAll('@' + item.name, '')); select(mentions.filter(m => m.id !== item.id));
          input.current?.focus();
        }}>{(item.kind === 'frame' || item.kind === 'region' || item.kind === 'range') &&
          <span className="chip-still">
            <video muted playsInline preload="metadata" src={videoUrl(workId, version.n) + '#t=' + (item.at! + .001)} />
            {item.box && <i style={{ left: item.box[0] / 10 + '%', top: item.box[1] / 10 + '%',
              width: item.box[2] / 10 + '%', height: item.box[3] / 10 + '%' }} />}
          </span>}{item.name}　×</button>)}
    </div>
    <Textarea ref={input} aria-label="给审片助手发消息" placeholder="说说想法，输入 @ 引用片段或素材" maxLength={2000}
      aria-autocomplete="list" aria-controls={query ? 'review-options' : undefined}
      aria-activedescendant={options[index] ? 'mention-' + index : undefined}
      readOnly={pending} value={draft} onBlur={() => setQuery(undefined)} onClick={() => setQuery(undefined)}
      onChange={e => update(e.target.value, e.target.selectionStart)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (query) {
          if (e.key === 'Escape') {
            e.preventDefault();
            if (!query.text) { change(draft.slice(0, query.start) + draft.slice(query.end)); focus(query.start); }
            setQuery(undefined); return;
          }
          if (['ArrowUp', 'ArrowDown'].includes(e.key) && options.length) {
            e.preventDefault(); setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length); return;
          }
          if ((e.key === 'Enter' || (e.key === 'Tab' && options.length)) && !e.shiftKey) {
            e.preventDefault(); if (options[index]) pick(options[index]); return;
          }
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) setQuery(undefined);
        }
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
      }} />
  </>;
}
