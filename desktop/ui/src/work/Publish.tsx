import { Checkbox } from '../components/ui/checkbox';
import { Field, FieldLabel } from '../components/ui/field';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { NativeSelect } from '../components/ui/native-select';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { platformLabel } from '../meta';
import { api, fileUrl } from '../api';
import { Sheet } from '../shell/Sheet';
import { useStudio } from '../store';
import type { Account, Publication } from '../../../server/types';
import { latestByAccount, publishHint } from './publicationStatus';

export interface Package {
  snapshot: string; auto: string[];
  workId: string; projectId: string; versionN: number;
  destination: string; title: string; body: string; tags: string[]; videoUrl: string; coverUrl: string;
}
interface AccountsPayload { accounts: Account[]; bridge: { available: boolean; reason?: string } }

const PUB_STATUS: Record<string, { label: string; cls: string }> = {
  queued: { label: '排队中', cls: '' }, publishing: { label: '上传中', cls: '' },
  success: { label: '已发出', cls: 'ok' }, failed: { label: '失败', cls: 'no' }, uncertain: { label: '待核对', cls: 'no' },
};

export function Publish({ data, close }: { data: Package; close(): void }) {
  const { toast, works } = useStudio();
  const inherited = works.find(w => w.id === data.workId)?.versions.find(v => v.n === data.versionN)?.inheritedPublish;
  const { auto } = data;
  const [snapshot, setSnapshot] = useState(data.snapshot);
  const [title, rename] = useState(data.title);
  const [body, revise] = useState(data.body);
  const [tags, tag] = useState(data.tags.map(t => '#' + t).join(' '));
  const [dirty, mark] = useState(false);
  const save = async () => {
    const updated = await api.patch<{ snapshot: string }>('/api/works/' + data.workId + '/publish', { title, body, tags: tags.split(/[\s,，#]+/).filter(Boolean),
      versionN: data.versionN, destination: data.destination, snapshot });
    mark(false);
    setSnapshot(updated.snapshot);
    return updated.snapshot;
  };
  const [accounts, setAccounts] = useState<AccountsPayload | null>(null);
  const [publications, setPublications] = useState<Publication[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [error, setError] = useState('');
  type Attempt = { finalize: boolean; ids: string[]; visibility: 'private' | 'public'; snapshot: string };
  const [retry, remember] = useState<Attempt>();
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); toast('已复制'); }
    catch { toast('请选中文案后手动复制'); }
  };
  const cover = fileUrl(data.coverUrl);

  const load = useCallback(async () => {
    try {
      const [a, p] = await Promise.all([
        api.get<AccountsPayload>('/api/accounts'),
        api.get<Publication[]>(`/api/works/${data.workId}/publications`),
      ]);
      setAccounts(a);
      setPublications(p.filter(x => x.versionN === data.versionN));
      if (!touched) {
        setSelected(a.accounts.filter(x => x.platform === data.destination && x.status === 'ok').map(x => x.id));
      }
    } catch (e) { setError((e as Error).message); }
  }, [data.workId, data.versionN, data.destination, touched]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (!publications.some(p => p.status === 'queued' || p.status === 'publishing')) return;
    const timer = setInterval(() => { void load(); }, 2_000);
    return () => clearInterval(timer);
  }, [publications, load]);

  const publishable = useMemo(() => (accounts?.accounts ?? []).filter(a => a.status === 'ok'), [accounts]);
  const selectedPlatforms = selected.map(id => accounts?.accounts.find(a => a.id === id)?.platform);
  const privateEligible = selected.length > 0 && selectedPlatforms.every(platform => platform === 'douyin');
  const effectiveVisibility = privateEligible ? visibility : 'public';
  const latest = useMemo(() => latestByAccount(publications), [publications]);
  // Submit the original group fingerprint, but name only unresolved recipients on the confirmation.
  const pendingIds = retry?.ids.filter(id => !latest.some(p =>
    p.accountId === id && (p.status === 'success' || p.status === 'failed')));
  const toggle = (id: string) => {
    remember(undefined);
    setTouched(true);
    setSelected(value => value.includes(id) ? value.filter(x => x !== id) : [...value, id]);
  };
  const publish = async (finalize: boolean, original?: Attempt) => {
    const ids = finalize ? auto : selected;
    const visibility = finalize ? 'public' : effectiveVisibility;
    if (!ids.length) return;
    if (original && (dirty || original.snapshot !== snapshot || original.visibility !== visibility ||
        original.ids.join() !== ids.join())) {
      remember(undefined);
      setError('发布内容或账号有变，请重新确认');
      return;
    }
    setBusy(true); setError(''); remember(undefined);
    let attempt: Attempt | undefined;
    try {
      const reviewed = dirty ? await save() : snapshot;
      attempt = original ?? { finalize, ids: [...ids], visibility, snapshot: reviewed };
      const common = { versionN: data.versionN, snapshot: reviewed, retryUncertain: !!original };
      const result = await api.post<{ publications: Publication[] }>(
        '/api/works/' + data.workId + (finalize ? '/finalize' : '/publish-to'),
        finalize ? { ...common, confirmed: true } : { ...common, accountIds: attempt.ids, visibility: attempt.visibility });
      toast(`已提交 ${result.publications.length} 个平台的发布`);
      await load();
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      if (message.includes('不确定')) remember(attempt);
    } finally { setBusy(false); }
  };

  return <Sheet label="发布包" onClose={close}>
    <h3>发布包</h3>{inherited && <p className="scope-warning">沿用了拼版前的文案，请按新剪辑核对标题、正文和话题。</p>}<div className="sd">{publishHint(selectedPlatforms)}</div>
    <div className="pubg" style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 14, alignItems: 'start' }}>
      <img alt="封面" src={cover} style={{ width: '100%', borderRadius: 10 }} />
      <div className="stack">
        {([['标题', title, rename], ['正文', body, revise], ['话题', tags, tag]] as const).map(([label, value, set]) =>
          <Field key={label}>
            <div className="flex items-center justify-between">
              <FieldLabel htmlFor={'copy-' + label}>{label}</FieldLabel>
              <Button variant="ghost" size="xs" onClick={() => copy(value)}>复制{label}</Button>
            </div>
            <Textarea id={'copy-' + label} className="min-h-9 max-h-36 resize-none" disabled={busy} aria-label={label} rows={label === '正文' ? 4 : 1}
              value={value} onChange={e => { set(e.target.value); mark(true); remember(undefined); }} /></Field>)}
        <Button variant="outline" size="sm" disabled={busy || !dirty} onClick={async () => {
          setBusy(true); setError('');
          try { await save(); toast('发布文案已保存'); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
        }}>保存文案</Button>
      </div>
    </div>
    <div className="sec2" style={{ marginTop: 18 }}>
      {auto.length > 0 && <div className="agr">
        <span>项目自动发布：{auto.map(id => accounts?.accounts.find(a => a.id === id)?.nickname ?? '账号不可用').join('、')}</span>
        <Button size="sm" disabled={busy || dirty || !accounts?.bridge.available || auto.some(id => !publishable.some(a => a.id === id))} onClick={() => void publish(true)}>确认定稿并公开发布</Button>
      </div>}
      <h3>选择发布账号</h3>
      {!accounts || accounts.bridge.available ? null
        : <div className="muted" style={{ color: 'var(--warn)' }}>{accounts.bridge.reason ?? '发布需要打开桌面客户端'}</div>}
      {accounts && accounts.bridge.available && publishable.length === 0 &&
        <div className="muted">还没有有效账号。到「账号」页添加并检测登录状态后就能直接发布。</div>}
      {privateEligible && <div className="agr" style={{ marginTop: 8 }}>
        <div style={{ flex: 1 }}><div className="an">抖音可见范围</div>
          <div className="am">只影响这次发到抖音的作品</div></div>
        <NativeSelect aria-label="抖音可见范围" value={visibility} onChange={e => { remember(undefined); setVisibility(e.target.value as 'public' | 'private'); }}>
          <option value="public">公开</option>
          <option value="private">仅自己可见</option>
        </NativeSelect>
      </div>}
      {publishable.length > 0 && <div className="stack">{publishable.map(account => {
        const record = latest.find(p => p.accountId === account.id);
        return <label key={account.id} className="agr" style={{ cursor: 'pointer' }}>
          <Checkbox checked={selected.includes(account.id)} onCheckedChange={() => toggle(account.id)} />
          <div style={{ flex: 1 }}>
            <div className="an">{account.nickname}　<span className="muted">{platformLabel(account.platform)}</span></div>
            <div className="am">{record ? `${PUB_STATUS[record.status]?.label ?? record.status}${record.createdAt ? ' · ' + timeText(record.createdAt) : ''}` : '还没发过这一版'}</div>
          </div>
          {record?.status === 'success' && record.url && <a className="link" href={record.url} target="_blank" rel="noreferrer">查看</a>}
        </label>;
      })}</div>}
      {latest.length > 0 && <div className="stack" style={{ marginTop: 10 }}>{latest.map(p => <div className="agr" key={p.id}>
        <span className={`st ${PUB_STATUS[p.status]?.cls ?? ''}`}>{PUB_STATUS[p.status]?.label ?? p.status}</span>
        <div style={{ flex: 1 }}><div className="an">{platformLabel(p.platform)}</div>
          <div className="am">{[p.visibility === 'private' ? '仅自己可见' : null, p.status === 'success' ? '已发出' : p.error ?? (p.status === 'publishing' ? '正在上传，可以关掉这个面板' : '等待上传')].filter(Boolean).join(' · ')}</div></div>
        {p.url && <a className="link" href={p.url} target="_blank" rel="noreferrer">打开作品</a>}
      </div>)}</div>}
      {error && <p role="alert" className="render-status failed">{error}</p>}
      {retry && !!pendingIds?.length && <Button variant="outline" size="sm" disabled={busy || dirty} onClick={() => void publish(retry.finalize, retry)}>
        已核对，重试{retry.visibility === 'private' ? '仅自己可见' : '公开'}发布到 {pendingIds.map(id => accounts?.accounts.find(a => a.id === id)?.nickname ?? id).join('、')}
      </Button>}
    </div>
    <div className="sf">
      <Button asChild variant="outline" size="sm"><a download={title + '.jpg'} href={cover}>保存封面</a></Button>
      <Button asChild variant="outline" size="sm"><a download={title + '.mp4'} href={fileUrl(data.videoUrl)}>保存视频</a></Button>
      <Button variant="outline" size="sm" onClick={() => copy([title, body, tags].join('\n\n'))}>复制全部文案</Button>
      <Button size="sm" disabled={!selected.length || busy || !accounts?.bridge.available}
        onClick={() => void publish(false)}>{busy ? '发布中…' : selected.length ? `发布到 ${selected.length} 个账号` : '发布到所选账号'}</Button>
      <Button variant="outline" size="sm" onClick={close}>完成</Button>
    </div>
  </Sheet>;
}

function timeText(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
