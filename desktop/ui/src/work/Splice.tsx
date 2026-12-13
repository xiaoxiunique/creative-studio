import { useState } from 'react';
import type { Version, Work } from '../../../server/types';
import { fileUrl } from '../api';
import { Sheet } from '../shell/Sheet';
import './splice.css';

export function Splice({ work, base, close, submit }: {
  work: Work; base: Version; close(): void; submit(picks: number[]): void;
}) {
  const [picks, set] = useState(() => base.edit.segments.map(() => base.n));
  const versions = work.versions.filter(v => v.shotBased);
  const mixed = new Set(picks).size > 1;
  const seconds = picks.reduce((sum, n, i) => {
    const { start, end } = versions.find(v => v.n === n)!.edit.segments[i].src;
    return sum + end - start;
  }, 0);
  return <Sheet label="挑段拼版" onClose={close}>
    <div className="splice">
      <h3>挑段拼版</h3>
      <p>每行选一个版本，按段号匹配，不识别插段或换序，请先预览。只用已有画面和声音，不调用助手。</p>
      <div className="splice-grid" style={{ gridTemplateColumns: '64px repeat(' + versions.length + ', minmax(126px, 1fr))' }}>
        {picks.map((n, i) => <div className="splice-row" key={i}>
          <b>第 {i + 1} 段</b>
          {versions.map(v => {
            const shot = v.edit.segments[i];
            if (!shot) return <span key={v.n}>没有此段</span>;
            const { start, end } = shot.src;
            const frame = Math.floor((start + end) * 15);
            return <button key={v.n} aria-label={'第 ' + (i + 1) + ' 段用 v' + v.n} aria-pressed={n === v.n}
              title={shot.caption} onClick={() => set(picks.map((p, j) => j === i ? v.n : p))}>
              <img loading="lazy" alt="" src={fileUrl('/api/works/' + work.id + '/versions/' + v.n + '/frames/' + frame)} />
              <span>v{v.n}　{(end - start).toFixed(1)} 秒</span>{n === v.n && <b>✓</b>}
            </button>;
          })}
        </div>)}
      </div>
      <footer>
        <span>{mixed ? '新版本 · ' + seconds.toFixed(1) + ' 秒 · 保留所有原版' : '从至少两个版本中选段'}</span>
        <button className="btn ghost" onClick={close}>取消</button>
        <button className="btn" disabled={!mixed} onClick={() => submit(picks)}>拼成新版本</button>
      </footer>
    </div>
  </Sheet>;
}
