import { Checkbox } from '../components/ui/checkbox';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { PlatformLogo } from '../components/PlatformLogo';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { DEST_LABEL, platformLabel } from '../meta';
import { Sheet } from '../shell/Sheet';
import { useStudio } from '../store';
import type { Account, AccountStatus, PublishPlatform } from '../../../server/types';

interface AccountRow extends Account { checking?: boolean }
interface AccountsPayload { canImport: boolean; accounts: AccountRow[]; bridge: { available: boolean; reason?: string } }
interface Importable {
  id: string; platform: PublishPlatform; uid: string; nickname: string;
  handle?: string | null; avatarUrl?: string | null; partition: string;
  sourceStatus: AccountStatus; sourceDetail?: string; sourceCheckedAt?: string;
}
interface ImportablePayload { available: boolean; reason?: string; accounts: Importable[]; bridge: { available: boolean; reason?: string } }

const PLATFORMS: PublishPlatform[] = ['xiaohongshu', 'douyin', 'channels', 'kuaishou', 'weibo', 'bilibili'];
const STATUS: Record<string, { label: string; cls: string }> = {
  ok: { label: '有效', cls: 'ok' }, expired: { label: '失效', cls: 'no' },
  verify: { label: '需验证', cls: 'no' }, banned: { label: '受限', cls: 'no' },
  error: { label: '检测出错', cls: 'no' }, unchecked: { label: '待检测', cls: '' },
};

export function Accounts() {
  const { toast } = useStudio();
  const [data, setData] = useState<AccountsPayload | null>(null);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [waiting, setWaiting] = useState<PublishPlatform | ''>('');
  const [importing, setImporting] = useState<ImportablePayload | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const load = async () => {
    try { setData(await api.get<AccountsPayload>('/api/accounts')); setError(''); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => {
    const initial = setTimeout(() => void load(), 0);
    const timer = setInterval(() => { void load(); }, 5_000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, []);
  const add = async (platform: PublishPlatform) => {
    setPicking(false); setWaiting(platform); setError('');
    try {
      const account = await api.post<Account>('/api/accounts/login', { platform });
      toast(`已添加 ${platformLabel(platform)} · ${account.nickname}`);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setWaiting(''); }
  };
  const check = async (id: string) => {
    try { await api.post<Account>(`/api/accounts/${id}/check`); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const relogin = async (id: string) => {
    const account = data?.accounts.find(a => a.id === id);
    if (!account) return;
    setWaiting(account.platform); setError('');
    try { await api.post<Account>('/api/accounts/login', { platform: account.platform, accountId: id }); await load(); }
    catch (e) { setError((e as Error).message); } finally { setWaiting(''); }
  };
  const remove = async (id: string) => {
    try { await api.delete(`/api/accounts/${id}`); toast('已移除账号和它的浏览器数据'); await load(); }
    catch (e) { setError((e as Error).message); }
  };
  const openImport = async () => {
    setImportError('');
    try {
      const payload = await api.get<ImportablePayload>('/api/accounts/importable');
      setImporting(payload);
      setPicked(payload.accounts.map(a => a.id));
    } catch (e) { setImportError((e as Error).message); }
  };
  const runImport = async () => {
    if (!picked.length) return;
    setImportBusy(true); setImportError('');
    try {
      const result = await api.post<{ accounts: Account[]; errors: Array<{ id: string; nickname?: string; error: string }> }>(
        '/api/accounts/import', { ids: picked });
      toast(`已导入 ${result.accounts.length} 个账号` + (result.errors.length ? `，${result.errors.length} 个没导入` : ''));
      if (result.errors.length) setImportError(result.errors.map(e => `${e.nickname ?? e.id}：${e.error}`).join('\n'));
      else setImporting(null);
      await load();
    } catch (e) { setImportError((e as Error).message); }
    finally { setImportBusy(false); }
  };
  const accounts = data?.accounts ?? [];
  const bridge = data?.bridge;
  return <section className="view on" style={{ display: 'block' }}><div className="page">
    <div className="lib-h mb-3"><h2>账号</h2><div className="ml-auto flex gap-2">
      {data?.canImport && <Button variant="outline" size="sm" disabled={!bridge?.available || !!waiting || importBusy} onClick={() => void openImport()}>从薯薯导入</Button>}
      <Button size="sm" disabled={!bridge?.available || !!waiting} onClick={() => setPicking(true)}>添加账号</Button>
    </div></div>
    <p className="muted" style={{ marginBottom: 16 }}>每个账号单独登录，登录状态只保存在这台 Mac 上。</p>
    {bridge && !bridge.available && <Alert className="mb-4"><AlertDescription>{bridge.reason ?? '请打开 Mac 版拾帧管理账号。'}</AlertDescription></Alert>}
    {waiting && <div className="recog"><div className="rr"><span>登录窗口</span><b className="platform-inline"><PlatformLogo platform={waiting} size={20} />{platformLabel(waiting)}</b></div>
      <p className="muted">请在弹出的窗口里完成登录；登录成功后这里会自动更新。</p></div>}
    {error && <p role="alert" className="render-status failed">{error}</p>}
    {accounts.length === 0 ? <div className="first-film"><div><b>还没有登录账号</b>
      <p>先加一个常用平台，作品准备好后就能直接发布。</p>
      <Button variant="link" onClick={() => setPicking(true)}>添加账号　→</Button></div></div>
      : <div className="agl">{accounts.map(account => <div className="agr" key={account.id}>
        <AccountAvatar account={account} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="an">{account.nickname}　<span className="muted">{platformLabel(account.platform)}</span></div>
          <div className="am">{account.checking ? '检测中…' : `${STATUS[account.status]?.label ?? account.status}${account.checkedAt ? ' · 上次检测 ' + whenText(account.checkedAt) : ' · 还没检测'}`}
            {account.detail ? ' · ' + account.detail : ''}</div>
        </div>
        <Badge variant={account.status === 'ok' ? 'secondary' : account.status === 'unchecked' ? 'outline' : 'destructive'}>
          {account.checking ? '检测中' : STATUS[account.status]?.label ?? account.status}</Badge>
        <Button variant="outline" size="xs" disabled={!bridge?.available || account.checking} onClick={() => void check(account.id)}>检测</Button>
        <Button variant="outline" size="xs" disabled={!bridge?.available || !!waiting} onClick={() => void relogin(account.id)}>重新登录</Button>
        <Button variant="outline" size="xs" onClick={() => void remove(account.id)}>移除</Button>
      </div>)}</div>}
    {importing && <Sheet label="从薯薯导入" onClose={() => !importBusy && setImporting(null)}>
      <h3>从薯薯导入登录</h3><div className="sd">先退出薯薯，再选择要导入的账号。拾帧只复制登录信息，不会改动原账号。</div>
      {!importing.available ? <p role="alert" className="render-status failed">{importing.reason ?? '没有找到薯薯的数据'}</p>
        : importing.accounts.length === 0 ? <div className="muted">薯薯里没有这六个平台的账号。</div>
        : <>
          <div className="agl">{importing.accounts.map(a => <label className="agr" key={a.id} style={{ cursor: 'pointer' }}>
            <Checkbox checked={picked.includes(a.id)} onCheckedChange={checked => setPicked(value =>
              checked ? [...value, a.id] : value.filter(id => id !== a.id))} />
            <AccountAvatar account={{ ...a, status: a.sourceStatus, id: a.id, createdAt: '', updatedAt: '' } as AccountRow} />
            <div style={{ flex: 1 }}>
              <div className="an">{a.nickname}　<span className="muted">{platformLabel(a.platform)}</span></div>
              <div className="am">薯薯里的状态：{STATUS[a.sourceStatus]?.label ?? a.sourceStatus}{a.sourceDetail ? ' · ' + a.sourceDetail : ''}</div>
            </div>
          </label>)}</div>
          <div className="sf" style={{ marginTop: 14 }}>
            <Button variant="outline" size="sm" disabled={importBusy} onClick={() => setPicked(importing.accounts.map(a => a.id))}>全选</Button>
            <Button variant="outline" size="sm" disabled={importBusy} onClick={() => setPicked([])}>清空</Button>
            <Button size="sm" aria-busy={importBusy} disabled={importBusy || !picked.length} onClick={() => void runImport()}>
              {importBusy ? '正在导入…' : `导入 ${picked.length} 个账号`}</Button>
          </div>
        </>}
      {importError && <p role="alert" className="render-status failed" style={{ whiteSpace: 'pre-line', marginTop: 12 }}>{importError}</p>}
    </Sheet>}
    {picking && <Sheet label="添加账号" width={520} className="platform-sheet" onClose={() => setPicking(false)}>
      <h3>添加账号</h3><div className="sd">选择平台后，Mac 会打开登录窗口。不会影响已登录的账号。</div>
      <div className="platform-grid">{PLATFORMS.map(platform => <button type="button" className="platform-tile" key={platform}
        disabled={!bridge?.available} onClick={() => void add(platform)}>
        <PlatformLogo platform={platform} size={40} />
        <span>{DEST_LABEL[platform]}</span>
      </button>)}</div>
      {bridge && !bridge.available && <p className="platform-reason">{bridge.reason ?? '请打开 Mac 版拾帧管理账号。'}</p>}
      <div className="sf"><Button variant="outline" onClick={() => setPicking(false)}>取消</Button></div>
    </Sheet>}
  </div></section>;
}

function AccountAvatar({ account }: { account: AccountRow }) {
  if (!account.avatarUrl) return <PlatformLogo platform={account.platform} size={34} />;
  return <span className="account-avatar">
    <img src={account.avatarUrl} alt="" style={{ width: 34, height: 34, borderRadius: 9 }} referrerPolicy="no-referrer" />
    <span className="account-avatar-badge"><PlatformLogo platform={account.platform} size={15} /></span>
  </span>;
}

function whenText(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
