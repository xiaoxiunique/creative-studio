import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { AGENT_NAME } from '../meta';
import { useStudio } from '../store';
import type { AgentId } from '../../../server/types';

export interface AgentInfo { id: AgentId; available: boolean; loggedIn: boolean; loginHint: string; models: string[] }
export interface Pairing { urls: string[]; token: string; link: string }

function usePairing() {
  const [p, setP] = useState<Pairing | null>(null);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let last = '', stopped = false;
    async function refresh() {
      try {
        const next = await api.get<Pairing>('/api/pairing');
        if (stopped || next.link === last) return;
        const image = await QRCode.toDataURL(next.link, { margin: 1, width: 360 });
        if (stopped) return;
        last = next.link;
        setP(next); setQr(image); setErr('');
      } catch (e) {
        if (stopped) return;
        last = '';
        setP(null); setQr(''); setErr((e as Error).message);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  return { p, qr, err };
}

export function PairingBox() {
  const { p, qr, err } = usePairing();
  if (err) return <div className="muted">{err}</div>;
  if (!p) return <div className="muted">正在检查 Tailscale…</div>;
  return <div className="obpair">
    <div className="qr">{qr && <img src={qr} alt="配对二维码" style={{ width: '100%' }} />}</div>
    <div><div className="ar">{p.urls[0].replace('http://', '')}<span>Tailscale</span></div>
      <div className="muted">iPhone 和 Mac 连接同一个 Tailscale 网络后，用拾帧扫码。无需连接同一个 Wi-Fi。</div>
    </div>
  </div>;
}

const sizeLabel = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1024 ** 2
  ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1024 ** 2).toFixed(1) + ' MB';

function LocalCache() {
  const { toast } = useStudio();
  const [size, setSize] = useState<number>();
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => api.get<{ bytes: number }>('/api/cache').then(r => setSize(r.bytes));
  useEffect(() => { load().catch(e => setError(e.message)); }, []);
  const clear = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ bytes: number }>('/api/cache/clear', { confirmed: true });
      toast('已清理 ' + sizeLabel(r.bytes) + ' 制作缓存');
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setConfirm(false); setBusy(false); }
  };
  return <div className="sec2">
    <h3>本机存储</h3>
    <div className="agl"><div className="agr">
      <div style={{ flex: 1 }}>
        <div className="an">{confirm ? '确认清理制作缓存？' : '可清理的制作缓存'}　{size === undefined ? '检查中…' : sizeLabel(size)}</div>
        <div className="am">只清理可重新生成的预览图和渲染片段。保留素材、配音、历史版本和未完成任务。</div>
        {error && <p role="alert">{error}</p>}
      </div>
      {confirm ? <>
        <button className="btn ghost sm" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
        <button className="btn sm" disabled={busy} aria-busy={busy} onClick={clear}>{busy ? '清理中…' : '确认清理'}</button>
      </> : <button className="btn ghost sm" disabled={!size} onClick={() => setConfirm(true)}>清理缓存</button>}
    </div></div>
  </div>;
}

export function Settings() {
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  useEffect(() => { api.get<AgentInfo[]>('/api/agents').then(setAgents); }, []);
  return <section className="view on" style={{ display: 'block' }}><div className="page">
    <div className="lib-h"><h2>设置</h2></div>
    <div className="sec2"><h3>连上手机</h3><div className="muted" style={{ marginBottom: 10 }}>在 iPhone 上打开拾帧，扫这个码。</div><PairingBox /></div>
    <div className="sec2"><h3>Agent</h3>
      {!agents ? <div className="muted">检查中…</div> : <div className="agl">{agents.map((a) => <div className="agr" key={a.id}>
        <div style={{ minWidth: 0 }}><div className="an">{AGENT_NAME[a.id]}</div>
          <div className="am">{!a.available ? '这台电脑上没装' : a.loggedIn ? `已登录 · ${a.models.length} 个模型` : '装好了，还没登录'}</div>
          {a.available && !a.loggedIn && <div className="cmd"><code>{a.loginHint}</code></div>}</div>
        <span className={`st ${a.loggedIn ? 'ok' : 'no'}`}>{a.loggedIn ? '● 能用' : '没登录'}</span>
      </div>)}</div>}
    </div>
    <LocalCache />
    <div className="sec2"><h3>发布</h3><div className="muted">在「账号」页登录小红书、抖音、视频号、快手、微博、哔哩哔哩。发布包准备好后可以直接选账号发布；项目设置里也可以打开「定稿后自动发布到」。登录和上传只在 Mac 上执行。</div></div>
  </div></section>;
}
