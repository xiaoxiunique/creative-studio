import { Alert, AlertTitle, AlertDescription } from './components/ui/alert';
import { Spinner } from './components/ui/spinner';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { NewProjectPage } from './views/NewProject';
import { Home } from './views/Home';
import { Materials } from './views/Materials';
import { Onboarding } from './views/Onboarding';
import { Settings } from './views/Settings';
import { Accounts } from './views/Accounts';
import { Chat } from './views/Chat';
import { Workspace } from './views/Workspace';
import { WorkView } from './views/Work';
import { WorksList } from './views/WorksList';
import { Sidebar } from './shell/Sidebar';
import { useStudio } from './store';
import { setToken } from './api';
import { useState } from 'react';

function TokenGate() {
  const [v, setV] = useState('');
  return <div className="ob" style={{ margin: 'auto' }}>
    <h1>连上本机服务</h1>
    <p className="lead">请粘贴数据目录中的本机口令（token）。打开 Mac 版拾帧可自动连接。</p>
    <Input aria-label="本机口令" value={v} onChange={(e) => setV(e.target.value)} placeholder="本机口令" />
    <div className="foot"><Button onClick={() => { setToken(v); location.reload(); }}>连接</Button></div>
  </div>;
}

export default function App() {
  const s = useStudio();
  const [creating, setCreating] = useState(false);
  const create = () => {
    document.querySelectorAll('video').forEach(v => v.pause());
    setCreating(true);
  };
  const electron = !!window.shizhen?.isElectron;
  const title = s.route.view === 'home' || !s.current ? '拾帧' : `${s.current.name} · 拾帧`;
  let body;
  if (!s.ready) body = <div className="startup" role="status"><Spinner />正在打开创作空间…</div>;
  else if (s.error?.includes('口令')) body = <TokenGate />;
  else if (!s.current && s.error) body = <div className="startup">
    <Alert variant="destructive" className="max-w-md">
      <AlertTitle>暂时无法打开创作空间</AlertTitle>
      <AlertDescription>{s.error}。请确认 Mac 上的拾帧服务正在运行。</AlertDescription>
      {s.route.view === 'chat' && <Button variant="link" onClick={s.refresh}>重试</Button>}
    </Alert>
  </div>;
  else if (!s.current) body = <Onboarding onCreate={create} />;
  else body = <section className="screen on" id="s-app">
    <Sidebar onCreate={create} />
    <div className="main">
      <Chat />
      {s.route.view === 'home' && (s.current.inspiration || s.projects.length === 1 ? <Workspace key={s.currentId} /> : <Home onCreate={create} />)}
      {s.route.view === 'ws' && <Workspace key={s.currentId} />}
      {s.route.view === 'lib' && <Materials key={s.currentId} />}
      {s.route.view === 'works' && <WorksList />}
      {s.route.view === 'work' && s.route.id && <WorkView key={location.hash} id={s.route.id} t={s.route.t} />}
      {s.route.view === 'settings' && <Settings />}
      {s.route.view === 'accounts' && <Accounts />}
    </div>
  </section>;
  return <div className={`window ${electron ? 'electron' : ''}`}>
    <div className="titlebar"><div className="lights"><i /><i /><i /></div><div className="ttl">{title}</div></div>
    <div className="content" inert={creating}>
      {s.current && s.error && !s.error.includes('口令') && <div className="err-bar">{s.error}</div>}
      {body}
    </div>
    {creating && <NewProjectPage onClose={() => setCreating(false)} />}
    <div className="toasts">{s.toasts.map((t, i) => <div key={i}>{t}</div>)}</div>
  </div>;
}
