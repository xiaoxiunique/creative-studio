import { useState } from 'react';
import { api } from '../api';
import { go, useStudio } from '../store';
import { Sheet } from '../shell/Sheet';
import type { Work } from '../../../server/types';

export function WorkActions({ work, busy }: { work: Work; busy: boolean }) {
  const studio = useStudio();
  const [open, show] = useState(false);
  const [saving, save] = useState(false);
  const [target, choose] = useState('');
  const change = async (move: boolean) => {
    const path = '/api/works/' + work.id;
    if (!move && !window.confirm('删除「' + work.title + '」的所有版本、对话和本地发布记录？保留素材，无法撤销。')) return;
    save(true);
    try {
      if (move) {
        await api.post(path + '/move', { projectId: target });
        studio.setCurrent(target);
      } else await api.delete(path);
      await studio.refresh();
      show(false);
      go(move ? '#/works/' + work.id : '#/works');
    } catch (e) { studio.toast((e as Error).message); }
    finally { save(false); }
  };
  return <>
    <button className="btn ghost sm" onClick={() => show(true)} disabled={busy} aria-label="管理作品">•••</button>
    {open && <Sheet label="管理作品" onClose={() => !saving && show(false)}>
      <h3>管理作品 · {work.title}</h3>
      {work.projectId === studio.freeplay?.id && <div className="stack">
        <p>转入项目会带上所有版本、对话和引用素材。共用素材会复制一份。</p>
        <select className="fsel" value={target} onChange={e => choose(e.target.value)}>
          <option value="">选择目标项目</option>
          {studio.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="btn" disabled={busy || saving || !target} onClick={() => change(true)}>转入项目</button>
      </div>}
      <button className="btn ghost sm" disabled={busy || saving} onClick={() => change(false)}>删除作品</button>
      <button className="btn ghost sm" disabled={saving} onClick={() => show(false)}>取消</button>
    </Sheet>}
  </>;
}
