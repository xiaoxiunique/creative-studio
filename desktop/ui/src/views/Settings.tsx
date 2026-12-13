import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '../components/ui/card';
import { Spinner } from '../components/ui/spinner';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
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
  if (err) return <Alert><AlertDescription>{err}</AlertDescription></Alert>;
  if (!p) return <div className="flex items-center gap-2" role="status"><Spinner />正在检查 Tailscale…</div>;
  return <div className="obpair">
    <div className="qr">{qr && <img src={qr} alt="配对二维码" style={{ width: '100%' }} />}</div>
    <div><Badge variant="secondary">Tailscale 已连接</Badge>
      <p className="muted mt-2">让 iPhone 和 Mac 连上同一个 Tailscale 网络，再用 iPhone 上的拾帧扫码。无需连接同一个 Wi-Fi。</p>
      <small className="muted">{p.urls[0].replace('http://', '')}</small>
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
  return <Card>
    <CardHeader><CardTitle>本机存储</CardTitle></CardHeader>
    <CardContent className="flex items-center gap-3">
      <div style={{ flex: 1 }}>
        <div className="font-medium">{confirm ? '确认清理制作缓存？' : '可清理的制作缓存'}　{size === undefined ? '检查中…' : sizeLabel(size)}</div>
        <div className="muted">只清理可重新生成的预览图和渲染片段。保留素材、配音、历史版本和未完成任务。</div>
        {error && <p role="alert">{error}</p>}
      </div>
      {confirm ? <>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(false)}>取消</Button>
        <Button size="sm" disabled={busy} aria-busy={busy} onClick={clear}>{busy ? '清理中…' : '确认清理'}</Button>
      </> : <Button variant="outline" size="sm" disabled={!size} onClick={() => setConfirm(true)}>清理缓存</Button>}
    </CardContent>
  </Card>;
}

export function Settings() {
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.get<AgentInfo[]>('/api/agents').then(setAgents).catch(e => setError(e.message)); }, []);
  return <section className="view on"><div className="page">
    <div className="settings-page mx-auto flex max-w-4xl flex-col gap-5">
      <h2>设置</h2>
      <Card>
        <CardHeader><CardTitle>连上手机</CardTitle></CardHeader>
        <CardContent><PairingBox /></CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>制作助手</CardTitle>
          <CardDescription>在项目设置里选择助手。更换助手不会影响已有版本。</CardDescription>
        </CardHeader>
        <CardContent>
          {error ? <Alert variant="destructive">{error}</Alert> : !agents ? <Spinner /> :
            agents.map(a => <div className="agr" key={a.id}>
              <div className="mr-auto min-w-0">
                <div className="an">{AGENT_NAME[a.id]}</div>
                {a.available && !a.loggedIn && <div className="am">在「终端」运行 <code>{a.loginHint}</code> 后登录</div>}
                {a.loggedIn && <div className="am">{a.models.length} 个模型</div>}
              </div>
              <Badge variant={a.loggedIn ? 'secondary' : 'outline'}>
                {!a.available ? '未安装' : a.loggedIn ? '已登录' : '待登录'}
              </Badge>
            </div>)}
        </CardContent>
      </Card>
      <LocalCache />
      <Card>
        <CardHeader>
          <CardTitle>发布账号</CardTitle>
          <CardDescription>在「账号」页登录平台。准备发布包不会对外发布。你可以手动选择账号，也可以在项目设置里指定确认定稿后自动发布的账号。登录和上传都在 Mac 上完成。</CardDescription>
        </CardHeader>
      </Card>
    </div>
  </div></section>;
}
