import { Input } from '../components/ui/input';
import { LibraryEmpty } from '../components/LibraryEmpty';
import { Images, Pencil, RotateCw } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { NativeSelect } from '../components/ui/native-select';
import { uploadFiles } from './uploadFiles';
import { useEffect, useState } from 'react';
import { api, fileUrl, newClientId } from '../api';
import { attachmentName, fmt, when } from '../meta';
import { go, useStudio } from '../store';
import type { Material, MaterialKind, Usage } from '../../../server/types';

const KIND_NAME: Record<MaterialKind, string> = { photo: '照片', screenshot: '截图', video: '视频', voice: '语音', note: '笔记', link: '链接' };
const isImage = (m: Material) => !!m.file && /\.(png|jpe?g|webp|gif|heic)$/i.test(m.file);
const isVideo = (m: Material) => !!m.file && /\.(mp4|mov|m4v)$/i.test(m.file);

export function MaterialPreview({ m, big, lazy }: { m: Material; big?: boolean; lazy?: boolean }) {
  if (big && m.kind === 'voice' && m.file)
    return <audio controls preload="metadata" style={{ maxWidth: '100%' }} src={fileUrl('/api/materials/' + m.id + '/file')} />;
  if (big && m.kind === 'note' && m.file)
    return <a href={fileUrl('/api/materials/' + m.id + '/file')} download={m.filename}>下载文档 · {m.filename}</a>;
  if (isImage(m)) return <img className="pvimg" src={fileUrl(`/api/materials/${m.id}/file`)} alt="" loading={lazy ? 'lazy' : undefined} style={big ? { aspectRatio: 'auto' } : undefined} />;
  if (isVideo(m)) return <video className="pvimg" src={fileUrl(`/api/materials/${m.id}/file`)} muted preload="metadata" controls={big} />;
  return <div className="note-tx">{m.text ?? attachmentName(m)}</div>;
}

const STAGES = { pending: '待理解', working: '理解中', ready: '已理解', failed: '无法理解' };

export function StageBadge({ m }: { m: Material }) {
  const stage = m.stage ?? 'pending';
  return <span className="material-stage" data-stage={stage} title={m.understandingError}>{STAGES[stage]}</span>;
}

function MaterialActions({ m }: { m: Material }) {
  const s = useStudio();
  const [correction, correct] = useState<string>();
  const [revision, edit] = useState<string>();
  const text = revision ?? m.text ?? '';
  const [name, rename] = useState(m.filename ?? '');
  const [confirm, ask] = useState(false);
  const [saving, wait] = useState(false);
  const save = async (patch?: object) => {
    const path = '/api/materials/' + m.id;
    wait(true);
    try {
      if (patch) await api.patch(path, patch);
      else await api.delete(path);
      await s.refresh();
      if (patch && 'text' in patch) edit(undefined);
      if (patch && 'understanding' in patch) correct(undefined);
      s.toast(!patch ? '已删除素材' : 'projectId' in patch ? '已移动素材'
        : 'retry' in patch ? '已重新排队' : 'filename' in patch ? '已保存名称' : '已保存修改');
    } catch (e) { s.toast((e as Error).message); } finally { wait(false); ask(false); }
  };
  return <fieldset className="stack" disabled={saving}>
    <section className="material-summary">
      <header><h4>助手的理解</h4>
        {correction === undefined && <Button size="xs" variant="ghost" onClick={() => correct(m.understanding ?? '')}>
          <Pencil />{m.understanding ? '修改' : '补充'}</Button>}
      </header>
      {correction === undefined ? <>
        <p>{m.understanding || m.understandingError || STAGES[m.stage ?? 'pending']}</p>
        {m.stage === 'failed' && <Button size="xs" variant="outline" onClick={() => save({ retry: true })}>
          <RotateCw />重新理解</Button>}
      </> : <>
        <Textarea autoFocus aria-label="助手的理解" value={correction} onChange={e => correct(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button size="xs" variant="ghost" onClick={() => correct(undefined)}>取消</Button>
          <Button size="xs" disabled={!correction.trim() || correction.trim() === m.understanding}
            onClick={() => save({ understanding: correction })}>保存理解</Button>
        </div>
      </>}
    </section>
    <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); void save({ filename: name }); }}>
      <Input aria-label="素材名称" placeholder="素材名称" value={name} maxLength={255} onChange={e => rename(e.target.value)} />
      <Button variant="outline" size="xs" disabled={!name.trim() || m.filename === name}>改名</Button>
    </form>
    <label htmlFor="material-text">{m.kind === 'voice' ? '语音转写' : m.kind === 'note' && !m.file ? '随记' : '说明'}</label>
    <Textarea id="material-text" rows={m.kind === 'note' ? 6 : 3} value={text} maxLength={50000}
      placeholder="这条素材是什么，哪里值得用" onChange={e => edit(e.target.value)} />
    <Button size="sm" disabled={!text.trim() || text === m.text} onClick={() => save({ text })}>保存修改</Button>
    <NativeSelect className="w-full" aria-label="移动到项目" value="" onChange={e => void save({ projectId: e.target.value })}>
      <option value="" disabled>移动到其他项目…</option>
      {[...s.projects, s.freeplay].map(p => p && p.id !== m.projectId && <option key={p.id} value={p.id}>{p.name}</option>)}
    </NativeSelect>
    {confirm ? <div>永久删除这条素材？
      <Button variant="outline" size="xs" onClick={() => ask(false)}>取消</Button>
      <Button variant="destructive" size="xs" onClick={() => void save()}>确认删除</Button>
    </div> : <Button variant="outline" size="xs" onClick={() => ask(true)}>删除素材</Button>}
  </fieldset>;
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
        <Button variant="outline" size="sm" style={{ marginLeft: 'auto' }} onClick={() => setNote(note ?? '')}>记想法</Button>
        <Button asChild size="sm" className="upl"><label>加素材<input type="file" multiple onChange={(e) => e.target.files && onDrop(e.target.files)} /></label></Button></div>
      {note !== null && <form className="panel note-editor" onSubmit={e => { e.preventDefault(); addNote(); }}>
        <Textarea autoFocus aria-label="素材笔记" placeholder="最近做了什么？有什么值得讲给别人听的细节？" value={note} onChange={e => setNote(e.target.value)} />
        <div className="pt"><Button type="button" variant="outline" size="xs" className="r" onClick={() => setNote(null)}>取消</Button>
          <Button size="xs" disabled={!note.trim() || saving}>存到素材库</Button></div>
      </form>}
      {!s.current?.inspiration && <div className="filt">
        <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>全部项目</button>
        <button className={scope === 'proj' ? 'on' : ''} onClick={() => setScope('proj')}>只看「{s.current?.name}」</button>
      </div>}
      {over && <div className="dropzone over" style={{ marginTop: 12 }}>松手就收进「{s.current?.name}」</div>}
      {days.map((d) => <div className="day" key={d}><h5>{d}</h5><div className="material-grid">
        {list.filter((x) => x.capturedAt.startsWith(d)).map((x) => {
          const u = usedCount(x.id);
          return <div key={x.id} data-mid={x.id} className={`mat ${sel === x.id ? 'on' : ''} ${s.route.focus === x.id ? 'flash' : ''}`} onClick={() => { if (sel !== x.id) { setUses([]); setSel(x.id); } }}>
            <span className="ty">{x.file && x.kind === 'note' ? '文档' : KIND_NAME[x.kind]}</span><StageBadge m={x} />
            <MaterialPreview m={x} />
            <div className="mb">{x.kind !== 'note' || x.file ? <b>{x.filename || x.text?.slice(0, 18) || x.file}</b> : null}<span>{s.projects.find((p) => p.id === x.projectId)?.name ?? '没归项目'} · {when(x.capturedAt)}{u > 0 && ' · 用在 ' + u + ' 处'}</span></div>
          </div>;
        })}
      </div></div>)}
      {!list.length && <LibraryEmpty icon={Images} title="还没有素材" hint="把照片、视频或录音拖到这里，也可以点「记想法」写下一句话。" />}
    </div>
    <aside className="drawer">
      {!m ? <><h4 style={{ fontSize: 12, color: 'var(--ink2)' }}>素材详情</h4><div className="muted">选择素材，查看内容和它在作品中的使用位置。</div></>
        : <>
          {m.file && <div className="big"><MaterialPreview m={m} big /></div>}
          <div><h3>{m.filename || (m.kind === 'note' ? '素材笔记' : m.text?.slice(0, 30) || m.file)}</h3><div className="muted" style={{ marginTop: 4 }}>{m.file && m.kind === 'note' ? '文档' : KIND_NAME[m.kind]} · {when(m.capturedAt)} · {STAGES[m.stage ?? 'pending']}</div></div>
          <MaterialActions key={m.id} m={m} />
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
