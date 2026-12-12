import { useCallback, useEffect, useRef, useState } from 'react';
import type { FilmStyle, Version } from '../../../server/types';
import { api } from '../api';
import { Sheet } from '../shell/Sheet';
import './film-style.css';

interface Preview { style: FilmStyle; jpeg: string }

export function StyleSheet({ id, version, index, agent, close, apply }: {
  id: string; version: Version; index: number; agent: string; close(): void; apply(style: FilmStyle): void;
}) {
  const count = version.edit.segments.length;
  const [styles, setStyles] = useState<FilmStyle[]>([]);
  const [choice, setChoice] = useState<FilmStyle>();
  const [frame, setFrame] = useState(index);
  const [preview, setPreview] = useState<Preview>();
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState('读取风格…');
  const request = useRef(0);

  const show = useCallback(async (style: FilmStyle, at: number, instruction?: string) => {
    const ticket = ++request.current;
    setFrame(at); setChoice(style); setPreview(undefined); setError('');
    setLoading(instruction ? '正在设计全片风格…' : '正在渲染预览…');
    try {
      const data = await api.post<Preview>('/api/works/' + id + '/style-preview',
        { versionN: version.n, style, index: at, instruction });
      if (ticket !== request.current) return;
      setChoice(data.style); setPreview(data);
      if (instruction) setPrompt(value => value.trim() === instruction ? '' : value);
    } catch (e) { if (ticket === request.current) setError((e as Error).message); }
    finally { if (ticket === request.current) setLoading(''); }
  }, [id, version.n]);
  useEffect(() => {
    let cancelled = false;
    api.get<FilmStyle[]>('/api/styles').then(list => {
      if (cancelled) return;
      setStyles(list);
      show(list.find(x => x.name !== version.edit.style?.name) ?? list[0], index);
    }).catch(e => { if (!cancelled) { setError(e.message); setLoading(''); } });
    return () => { cancelled = true; };
  }, [index, show, version.edit.style?.name]);

  return <Sheet label="全片风格" onClose={close}>
    <h3>全片风格</h3>
    <p className="sd">基于 v{version.n} 生成新版本，保留原声、文案、素材和剪辑节奏。</p>
    <div className="look-grid">
      <div>
        <div className="look-img" role="status">
          {preview ? <img alt="全片风格预览" src={'data:image/jpeg;base64,' + preview.jpeg} />
            : loading ? <><span className="spin" />{loading}</> : '暂无预览'}
        </div>
        <div className="look-nav">
          <button aria-label="上一段" disabled={!choice || !frame || !!loading} onClick={() => show(choice!, frame - 1)}>‹</button>
          第 {frame + 1} / {count} 段
          <button aria-label="下一段" disabled={!choice || frame + 1 >= count || !!loading} onClick={() => show(choice!, frame + 1)}>›</button>
        </div>
      </div>
      <div className="look-settings">
        <b>选择画面与字幕样式</b>
        {styles.map(style => <button className="look-row" key={style.layout} aria-pressed={JSON.stringify(style) === JSON.stringify(choice)}
          onClick={() => { setPrompt(''); show(style, frame); }}>
          <span style={{ background: style.background, color: style.ink }}>Aa<i style={{ background: style.accent }} /></span>
          <div><b>{style.name}</b><small>{{ journal: '暖色纸张 · 大字引文', terminal: '冷色界面 · 荧光刻度', cinema: '黑白画面 · 居中排版' }[style.layout]}</small></div>
          {JSON.stringify(style) === JSON.stringify(choice) && <strong>✓</strong>}
        </button>)}
        <label htmlFor="style-idea">或描述你想要的风格</label>
        <textarea id="style-idea" maxLength={500} value={prompt} onChange={e => setPrompt(e.target.value)}
          placeholder="比如：深蓝底、浅金字，字幕小一点，像电影片尾。" />
        <button className="btn ghost sm" title={agent} disabled={!prompt.trim() || !choice || !!loading}
          onClick={() => show(choice!, frame, prompt.trim())}>用 {agent.split(' / ')[0]} 预览自定义风格</button>
      </div>
    </div>
    {error && <p className="render-status failed" role="alert">{error}</p>}
    <div className="sf"><span className="muted">{prompt.trim() ? '请先预览描述的风格' : preview?.style.name}</span>
      <button className="btn ghost" onClick={close}>取消</button>
      <button className="btn" disabled={!preview || !!prompt.trim() || JSON.stringify(version.edit.style) === JSON.stringify(preview.style)}
        onClick={() => apply(preview!.style)}>应用到全片 · {count} 段</button>
    </div>
  </Sheet>;
}
