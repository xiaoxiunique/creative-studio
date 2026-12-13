import { Switch } from '../components/ui/switch';
import { Disclosure } from '../components/Disclosure';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { NativeSelect } from '../components/ui/native-select';
import { Input } from '../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { planFromSentence, planCredit, useAgents, type Draft } from './projectPlanning';
import { templates, templateDraft } from './projectTemplates';
import './new-project.css';
import { Sheet } from '../shell/Sheet';
import { api } from '../api';
import { DEST_LABEL, TYPE_LABEL } from '../meta';
import { go, useStudio } from '../store';
import { AgentPicker } from './AgentPicker';
import type { Account, AgentChoice, Project, ProjectSettings, ProjectType, Trigger } from '../../../server/types';
import type { AgentInfo } from './Settings';

const TRIGGERS: { label: string; value: Trigger[] }[] = [
  { label: '只在我说的时候', value: [{ kind: 'manual' }] },
  { label: '收到新素材后，等 5 分钟出选题', value: [{ kind: 'manual' }, { kind: 'material' }] },
  { label: '每 2 小时（仅记录，尚未执行）', value: [{ kind: 'schedule', cron: '0 */2 * * *' }] },
  { label: '每天 9:00（仅记录，尚未执行）', value: [{ kind: 'schedule', cron: '0 9 * * *' }] },
];
const trigIndex = (t: Trigger[]) => Math.max(0, TRIGGERS.findIndex((x) => JSON.stringify(x.value) === JSON.stringify(t)));

function SettingsForm({ project, agents, saving, onCancel, onSave }: {
  project: Draft; agents: AgentInfo[] | null; saving: boolean; onCancel(): void; onSave(draft: Draft): void;
}) {
  const [name, setName] = useState(project.name);
  const [type, setType] = useState(project.type);
  const [st, setSt] = useState(project.settings);
  const [sources, setSources] = useState(st.sources.join('、'));
  const [avoid, setAvoid] = useState(st.avoid.join('、'));
  const [accounts, setAccounts] = useState<Account[]>([]);
  useEffect(() => { api.get<{ accounts: Account[] }>('/api/accounts').then(r => setAccounts(r.accounts)).catch(() => {}); }, []);
  const set = (patch: Partial<ProjectSettings>) => setSt({ ...st, ...patch });
  const split = (value: string) => value.split(/[、,，]/).map(x => x.trim()).filter(Boolean);
  const editing = !!project.id;
  const more = <>
    <label htmlFor="np-type">项目类型</label>
    <NativeSelect id="np-type" className="w-full" value={type} onChange={e => setType(e.target.value as ProjectType)}>
      {(Object.keys(TYPE_LABEL) as ProjectType[]).map(k => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}
    </NativeSelect>
    <label htmlFor="np-sources">素材来源</label>
    <Input id="np-sources" type="text" value={sources} placeholder="用顿号分隔" onChange={e => setSources(e.target.value)} />
    <label htmlFor="np-triggers">什么时候开工</label>
    <NativeSelect id="np-triggers" className="w-full" value={trigIndex(st.triggers)} onChange={e => set({ triggers: TRIGGERS[Number(e.target.value)].value })}>
      {TRIGGERS.map((t, i) => <option key={i} value={i} disabled={t.value[0].kind === 'schedule'}>{t.label}</option>)}
    </NativeSelect>
    <label htmlFor="np-review">我怎么参与</label>
    <Input id="np-review" type="text" value={st.review} onChange={e => set({ review: e.target.value })} />
    <label htmlFor="np-avoid">不要出现</label>
    <Input id="np-avoid" type="text" value={avoid} placeholder="比如：夸大效果、替我编经历" onChange={e => setAvoid(e.target.value)} />
    <label>定稿后自动发布到</label>
    {accounts.filter(a => a.status === 'ok').length === 0
      ? <div className="muted">还没有有效账号。到「账号」页添加后，再回来选择。</div>
      : <div className="stack">{accounts.filter(a => a.status === 'ok').map(a => <label key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Switch checked={(st.autoPublishAccounts ?? []).includes(a.id)}
          onCheckedChange={checked => set({ autoPublishAccounts: checked
            ? [...(st.autoPublishAccounts ?? []), a.id]
            : (st.autoPublishAccounts ?? []).filter(id => id !== a.id) })} />
        {a.nickname} · {DEST_LABEL[a.platform]}
      </label>)}</div>}
    <div className="muted col-span-2">默认关闭。在发布包中确认定稿后才自动公开发布，草稿不发；同一版本同一账号不会重复发。</div>
  </>;
  return <form onSubmit={e => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    onSave({ name: name.trim(), type, settings: { ...st, sources: split(sources), avoid: split(avoid) } });
  }}>
    <fieldset disabled={saving} className="np-form">
      <label htmlFor="np-name">项目名称</label>
      <Input id="np-name" type="text" placeholder="给项目起个名字" value={name} onChange={e => setName(e.target.value)} />
      <label htmlFor="np-goal">创作目标</label>
      {editing ? <Input id="np-goal" type="text" value={st.goal} onChange={e => set({ goal: e.target.value })} />
        : <Textarea id="np-goal" rows={3} placeholder="想做什么样的视频？" value={st.goal} onChange={e => set({ goal: e.target.value })} />}
      <label htmlFor="np-audience">给谁看</label>
      <Input id="np-audience" type="text" placeholder="目标观众" value={st.audience} onChange={e => set({ audience: e.target.value })} />
      <label htmlFor="np-destination">交付到哪</label>
      <NativeSelect id="np-destination" className="w-full" value={st.destination} onChange={e => set({ destination: e.target.value as ProjectSettings['destination'] })}>
        {Object.entries(DEST_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </NativeSelect>
      <label htmlFor="np-ratio">画面比例</label>
      <NativeSelect id="np-ratio" className="w-full" value={st.ratio ?? ''} onChange={e => set({ ratio: e.target.value || undefined })}>
        <option value="">交给助手</option>
        {[...new Set(['16:9', '9:16', '1:1', '3:4', '4:3', st.ratio].filter(Boolean))].map(r => <option key={r}>{r}</option>)}
      </NativeSelect>
      <label>制作助手</label><AgentPicker agents={agents} choice={st.production} onChange={production => set({ production })} />
      {editing && more}
    </fieldset>
    {!editing && <Disclosure title="更多设置 · 类型、素材来源与审核">
      <fieldset className="np-form" disabled={saving}>{more}</fieldset>
    </Disclosure>}
    <div className="sf">
      <span className="muted">发布前由你确认</span>
      <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>{editing ? '取消' : '上一步'}</Button>
      <Button aria-busy={saving} disabled={saving || !name.trim()}>
        {editing ? saving ? '保存中…' : '保存' : saving ? '创建中…' : '创建项目'}
      </Button>
    </div>
  </form>;
}

export function ProjectSettingsSheet({ project, onClose }: { project: Project; onClose(): void }) {
  const s = useStudio();
  const agents = useAgents();
  const [saving, setSaving] = useState(false);
  const save = async (draft: Draft) => {
    setSaving(true);
    try {
      await api.patch('/api/projects/' + project.id, draft);
      await s.refresh(); onClose(); s.toast('已保存项目设置');
    } catch (e) { s.toast((e as Error).message); } finally { setSaving(false); }
  };
  return <Sheet label="项目设置" onClose={() => !saving && onClose()}>
    <h3>项目设置</h3><div className="sd">新的作品按新设置来，做好的不受影响。</div>
    <SettingsForm agents={agents} project={project} saving={saving} onCancel={onClose} onSave={save} />
    <Button variant="outline" size="sm" disabled={saving} onClick={async () => {
      if (!window.confirm('删除「' + project.name + '」及全部作品、对话和本地发布记录？原始素材将保留在路人模式。无法撤销。')) return;
      setSaving(true);
      try {
        await api.delete('/api/projects/' + project.id);
        await s.refresh(); onClose(); go('#/home');
      } catch (e) { s.toast((e as Error).message); setSaving(false); }
    }}>删除项目</Button>
  </Sheet>;
}

export function NewProjectPage({ onClose }: { onClose(): void }) {
  const s = useStudio();
  const agents = useAgents();
  const [selection, setSelection] = useState<AgentChoice>();
  const choice = selection ?? { agent: agents?.find(a => a.loggedIn)?.id ?? 'claude' };
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<'plan' | 'save' | null>(null);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const page = useRef<HTMLElement>(null);
  const template = templates.find(t => t.id === draft?.settings.templateId);
  const busy = !!pending || closing;
  useEffect(() => {
    page.current?.scrollTo(0, 0);
    page.current?.focus({ preventScroll: true });
  }, [draft]);
  const back = () => {
    if (busy) return;
    setError('');
    if (draft) setDraft(null);
    else setClosing(true);
  };
  const plan = async () => {
    if (!text.trim() || busy) return;
    setPending('plan'); setError('');
    try { setDraft(await planFromSentence(text.trim(), choice)); }
    catch (e) { setError((e as Error).message); }
    finally { setPending(null); }
  };
  const create = async (data: Draft) => {
    setPending('save'); setError('');
    try {
      const project = await api.post<Project>('/api/projects/confirm', data);
      await s.refresh(); s.setCurrent(project.id); go('#/ws');
      setClosing(true);
      s.toast('已创建「' + project.name + '」');
    } catch (e) { setError((e as Error).message); setPending(null); }
  };
  return <section className={'project-page' + (closing ? ' leaving' : '')} aria-label="新建项目" ref={page} tabIndex={-1}
    onAnimationEnd={e => { if (closing && e.animationName === 'project-out') onClose(); }}
    onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) back(); }}>
    <div className="project-bar">拾帧</div>
    <div className="project-wrap">
      <nav><button onClick={back} disabled={busy}><span>‹</span> {draft ? '返回选择' : '返回'}</button></nav>
      {!draft ? <main className="project-gallery">
        <header>
          <div><h1>新建项目</h1><p>直接描述想做的视频，或从下面的示例里找灵感。</p></div>
          <Button variant="outline" disabled={busy} onClick={() => { setError(''); setDraft(templateDraft(undefined, choice)); }}>＋ 从空白开始</Button>
        </header>
        <div className="scenario-list">
          {templates.map(t => <button className="scenario" key={t.id} disabled={busy}
            onClick={() => { setError(''); setDraft(templateDraft(t, choice)); }}>
            <div className="scene-art"><img alt="" src={'/projects/' + t.id + '.svg'} /><time>{t.duration}</time></div>
            <div className="scene-copy"><h2>{t.label}<span>↗</span></h2><p>{t.example}</p></div>
          </button>)}
        </div>
        <div className="project-custom">
          <label htmlFor="project-description">或者，描述你想做的项目</label>
          <div className="project-prompt">
            <Textarea id="project-description" value={text} disabled={busy} onChange={e => { setText(e.target.value); setError(''); }}
              placeholder="说说你想做什么视频、有哪些素材，或希望观众看到什么。" />
            <div className="plan-row"><AgentPicker agents={agents} choice={choice} disabled={busy} onChange={setSelection} />
              <Button disabled={busy || !text.trim() || !agents?.some(a => a.id === choice.agent && a.loggedIn)} aria-busy={pending === 'plan'} onClick={plan}>
                {pending === 'plan' ? '正在整理方案…' : '生成方案'}
              </Button>
            </div>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
      </main> : <main className="project-review">
        <aside>
          {template ? <>
            <div className="scene-art"><img src={'/projects/' + template.id + '.svg'} alt="" /></div>
            <div className="scene-outline">
              <small>示例选题　/　{template.duration}</small><h2>{template.example}</h2>
              <ol>{template.structure.map((line, i) => <li key={line}><span>0{i + 1}</span>{line}</li>)}</ol>
              <small>建议准备</small><p>{template.sources.join('、')}</p>
            </div>
          </> : <div className="scene-outline">
            <small>{draft.plannedBy ? '你的描述' : '空白项目'}</small>
            <h2>{draft.plannedBy ? text : '从你自己的想法开始'}</h2>
            <p>{draft.plannedBy ? planCredit(draft) : '只填项目名称就可以创建。素材、创作目标和制作助手，之后都能在项目设置里调整。'}</p>
          </div>}
        </aside>
        <div className="project-detail">
          <h1>{template?.label ?? (draft.plannedBy ? '确认项目方案' : '新建空白项目')}</h1>
          <p>确认后进入创作空间，不会自动发布。</p>
          <SettingsForm project={draft} agents={agents} saving={busy} onCancel={back} onSave={create} />
          {error && <p role="alert">{error}</p>}
        </div>
      </main>}
    </div>
  </section>;
}
