import { uploadFiles } from './uploadFiles';
import { useEffect, useState } from 'react';
import { api, fileUrl, newClientId } from '../api';
import { fmt, when } from '../meta';
import { go, useStudio } from '../store';
import type { Material, MaterialKind, Usage } from '../../../server/types';

const KIND_NAME: Record<MaterialKind, string> = { photo: '照片', screenshot: '截图', video: '视频', voice: '语音', note: '笔记', link: '链接' };
const isImage = (m: Material) => !!m.file && /\.(png|jpe?g|webp|gif|heic)$/i.test(m.file);
const isVideo = (m: Material) => !!m.file && /\.(mp4|mov|m4v)$/i.test(m.file);

export function MaterialPreview({ m, big }: { m: Material; big?: boolean }) {
  if (isImage(m)) return <img className="pvimg" src={fileUrl(`/api/materials/${m.id}/file`)} alt="" style={big ? { aspectRatio: 'auto' } : undefined} />;
  if (isVideo(m)) return <video className="pvimg" src={fileUrl(`/api/materials/${m.id}/file`)} muted preload="metadata" controls={big} />;
  return <div className="note-tx">{m.text ?? m.filename ?? m.file}</div>;
}

export function Materials() {
  const s = useStudio();
  const [scope, setScope] = useState<'all' | 'proj'>(s.route.focus ? 'all' : 'proj');
  const [sel, setSel] = useState<string | null>(s.route.focus ?? null);
  const [uses, setUses] = useState<Usage[]>([]);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const addNote = async () => {
    if (!note?.trim() || saving) return;
    setSaving(true);
    try {
      const saved = await api.post<Material>('/api/materials/text', {
        kind: 'note', projectId: s.currentId, clientId: newClientId(), text: note.trim(),
      });
      await s.refresh(); setSel(saved.id); setNote(null);
    } catch (e) { s.toast((e as Error).message); } finally { setSaving(false); }
  };
  const list = s.materials.filter((m) => m.projectId === s.currentId || (scope === 'all' && !s.current?.inspiration && m.projectId !== s.freeplay?.id));
  const days = [...new Set(list.map((m) => m.capturedAt.slice(0, 10)))];
  const usedCount = (id: string) => s.works.reduce((n, w) => {
    const v = w.versions.find((x) => x.n === w.currentVersion);
    if (v?.materialIds?.includes(id) || v?.motion?.images.includes(id) || v?.edit.segments.some(s => s.original?.materialId === id)) return n + 1;
    return n + (v ? v.edit.segments.filter((g) => g.overlays.some((o) => o.materialId === id)).length : 0);
  }, 0);
  useEffect(() => {
    if (!sel) return;
    let stale = false;
    api.get<Usage[]>(`/api/materials/${sel}/usages`).catch(() => []).then(rows => { if (!stale) setUses(rows); });
    return () => { stale = true; };
  }, [sel, s.works]);
  useEffect(() => { if (s.route.focus) document.querySelector(`[data-mid="${s.route.focus}"]`)?.scrollIntoView({ block: 'center' }); }, [s.route.focus]);
  const m = list.find((x) => x.id === sel);
  const onDrop = async (files: FileList) => {
    try { await uploadFiles(files, s.currentId); s.toast(`收进来 ${files.length} 条`); } catch (e) { s.toast((e as Error).message); }
  };
  return <section className="view on" id="v-lib">
    <div className="lib" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDrop(e.dataTransfer.files); }}>
      <div className="lib-h"><h2>素材库</h2><span>{list.length} 条</span>
        <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={() => setNote(note ?? '')}>记想法</button>
        <label className="btn ghost sm upl">加素材<input type="file" multiple onChange={(e) => e.target.files && onDrop(e.target.files)} /></label></div>
      {note !== null && <form className="panel note-editor" onSubmit={e => { e.preventDefault(); addNote(); }}>
        <textarea autoFocus aria-label="素材笔记" placeholder="最近做了什么？有什么值得讲给别人听的细节？" value={note} onChange={e => setNote(e.target.value)} />
        <div className="pt"><button type="button" className="btn ghost xs r" onClick={() => setNote(null)}>取消</button>
          <button className="btn xs" disabled={!note.trim() || saving}>存到素材库</button></div>
      </form>}
      {!s.current?.inspiration && <div className="filt">
        <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>全部项目</button>
        <button className={scope === 'proj' ? 'on' : ''} onClick={() => setScope('proj')}>只看「{s.current?.name}」</button>
      </div>}
      {over && <div className="dropzone over" style={{ marginTop: 12 }}>松手就收进「{s.current?.name}」</div>}
      {days.map((d) => <div className="day" key={d}><h5>{d}</h5><div className="grid">
        {list.filter((x) => x.capturedAt.startsWith(d)).map((x) => {
          const u = usedCount(x.id);
          return <div key={x.id} data-mid={x.id} className={`mat ${sel === x.id ? 'on' : ''} ${s.route.focus === x.id ? 'flash' : ''}`} onClick={() => { if (sel !== x.id) { setUses([]); setSel(x.id); } }}>
            <span className="ty">{KIND_NAME[x.kind]}</span>{u > 0 && <span className="us">用在 {u} 处</span>}
            <MaterialPreview m={x} />
            <div className="mb"><b>{x.text?.slice(0, 18) || x.file}</b><span>{s.projects.find((p) => p.id === x.projectId)?.name ?? '没归项目'} · {when(x.capturedAt)}</span></div>
          </div>;
        })}
      </div></div>)}
      {!list.length && <div className="empty-ws"><b>这里还没有</b>拖入照片、视频或录音，也可以先记下一句话。</div>}
    </div>
    <aside className="drawer">
      {!m ? <><h4 style={{ fontSize: 12, color: 'var(--ink2)' }}>素材详情</h4><div className="muted">点一条素材，看它被哪条片子的第几秒用了。</div></>
        : <>
          {m.file && <div className="big"><MaterialPreview m={m} big /></div>}
          <div><h3>{m.kind === 'note' ? '素材笔记' : m.text?.slice(0, 30) || m.file}</h3><div className="muted" style={{ marginTop: 4 }}>{KIND_NAME[m.kind]} · {when(m.capturedAt)}</div></div>
          {m.text && <div className="quote" style={{ marginTop: 0 }}>{m.text}</div>}
          <div><h4 style={{ fontSize: 12, color: 'var(--ink2)', fontWeight: 600 }}>用在了哪里</h4>
            {uses.length ? <div className="uses">{uses.map((u, k) => {
              const w = s.works.find((x) => x.id === u.workId);
              return <button className="use" key={k} onClick={() => { if (w) s.setCurrent(w.projectId); go(`#/works/${u.workId}?v=${u.versionN}` + (u.reference ? '' : '&t=' + u.atSec)); }}>
                <div style={{ minWidth: 0 }}><b>{w?.title ?? u.workId}</b><span>v{u.versionN}{w?.currentVersion === u.versionN ? '（当前）' : ''}</span></div><span className="tc">{u.reference ? '创作参考' : fmt(u.atSec)}</span></button>;
            })}</div> : <div className="none">还没被用过。</div>}
          </div>
        </>}
    </aside>
  </section>;
}
