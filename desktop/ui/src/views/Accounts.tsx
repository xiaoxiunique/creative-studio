import { useEffect, useState } from 'react';
import { api } from '../api';
import { DEST_LABEL, platformLabel } from '../meta';
import { Sheet } from '../shell/Sheet';
import { useStudio } from '../store';
import type { Account, PublishPlatform } from '../../../server/types';

interface AccountRow extends Account { checking?: boolean }
interface AccountsPayload { accounts: AccountRow[]; bridge: { available: boolean; reason?: string } }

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
  const load = async () => {
    try { setData(await api.get<AccountsPayload>('/api/accounts')); setError(''); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 5_000);
    return () => clearInterval(timer);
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
  const accounts = data?.accounts ?? [];
  const bridge = data?.bridge;
  return <section className="view on" style={{ display: 'block' }}><div className="page">
    <div className="lib-h"><h2>账号</h2><button className="btn sm" disabled={!bridge?.available || !!waiting} onClick={() => setPicking(true)}>添加账号</button></div>
    <p className="muted" style={{ marginBottom: 16 }}>登录只在 Mac 上做。每个账号一个持久的浏览器分区，拾帧不做定时清理，也不会把 Cookie 写进数据库。</p>
    {bridge && !bridge.available && <div className="err-bar" style={{ marginBottom: 14 }}>{bridge.reason ?? '发布需要打开桌面客户端'}</div>}
    {waiting && <div className="recog"><div className="rr"><span>登录窗口</span><b>{platformLabel(waiting)}</b></div>
      <p className="muted">请在弹出的窗口里完成登录；登录成功后这里会自动更新。</p></div>}
    {error && <p role="alert" className="render-status failed">{error}</p>}
    {accounts.length === 0 ? <div className="first-film"><div><b>还没有登录账号</b>
      <p>先加一个常用平台，作品准备好后就能直接发布。</p>
      <button onClick={() => setPicking(true)}>添加账号　→</button></div></div>
      : <div className="agl">{accounts.map(account => <div className="agr" key={account.id}>
        <AccountAvatar account={account} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="an">{account.nickname}　<span className="muted">{platformLabel(account.platform)}</span></div>
          <div className="am">{account.checking ? '检测中…' : `${STATUS[account.status]?.label ?? account.status}${account.checkedAt ? ' · 上次检测 ' + whenText(account.checkedAt) : ' · 还没检测'}`}
            {account.detail ? ' · ' + account.detail : ''}</div>
        </div>
        <span className={`st ${account.status === 'ok' ? 'ok' : account.status === 'unchecked' ? '' : 'no'}`}>
          {account.checking ? '检测中' : STATUS[account.status]?.label ?? account.status}</span>
        <button className="btn ghost xs" disabled={!bridge?.available || account.checking} onClick={() => void check(account.id)}>检测</button>
        <button className="btn ghost xs" disabled={!bridge?.available || !!waiting} onClick={() => void relogin(account.id)}>重新登录</button>
        <button className="btn ghost xs" onClick={() => void remove(account.id)}>移除</button>
      </div>)}</div>}
    {picking && <Sheet label="添加账号" onClose={() => setPicking(false)}>
      <h3>添加账号</h3><div className="sd">选择平台后，Mac 会打开登录窗口。已登录的账号会保持原来的浏览器环境。</div>
      <div className="stack">{PLATFORMS.map(platform => <button className="btn ghost" key={platform}
        disabled={!bridge?.available} onClick={() => void add(platform)}>{DEST_LABEL[platform]}</button>)}</div>
    </Sheet>}
  </div></section>;
}

function AccountAvatar({ account }: { account: AccountRow }) {
  return account.avatarUrl
    ? <img src={account.avatarUrl} alt="" style={{ width: 34, height: 34, borderRadius: 9 }} referrerPolicy="no-referrer" />
    : <span style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--soft)', display: 'grid', placeItems: 'center', fontSize: 12 }}>
      {platformLabel(account.platform).slice(0, 1)}</span>;
}

function whenText(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
