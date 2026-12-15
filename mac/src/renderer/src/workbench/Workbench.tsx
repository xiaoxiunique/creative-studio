import { Activity, Settings, WifiOff } from 'lucide-react';
import { Button } from "../components/ui/button";
import { SettingsPage, type SettingsGroup } from '../SettingsPage';
import { FirstRun, libraryStatus } from "./LibrarySetup";
import type { LibraryConfig } from "@shared/library";
import { blockInDemo, DemoNotice } from "./DemoNotice";
import { Brand } from '../components';
import { OpsLibrary } from '../ops/Library';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppState } from "@shared/types";
import { bridge, invoke, type Route } from "../api";
import { formatMemory, type AppUsage } from "@shared/usage";
import { MainWindow } from "../MainWindow";
import { CreationMode } from "../creation/CreationMode";
import { OpsMode } from "../ops/OpsMode";
import { isActiveRun } from "../creation/types";
import { useCreation } from "../creation/useCreation";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "../icons";
import { amuxTarget } from "./amuxSettings";
import { MODES, initialMode, loadMode, modeForShortcut, saveMode, type Mode } from "./modes";

/** 主窗口外壳：最左一列模式栏（⌘1–3 切换，红绿灯在它顶上），账号模式就是原来的 MainWindow。
 *  三个模式叠放，只切可见性和交互，不必重新布局整页，也不会断开创作的 WebSocket。
 *  创作的状态在这里持有；模式栏的徽标是创作里有一轮正在做的项目数 */
const ICON: Record<Mode, IconName> = { accounts: "person", creation: "film", ops: "chart" };

type Props = { state: AppState; route: Route; navigate: (to: string) => void };

export function Workbench(props: Props) {
  const [first, setFirst] = useState<LibraryConfig | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    void libraryStatus().then(status => {
      if (live) setFirst(status?.ok && status.data.root === null ? status.data : null);
    }).catch(() => { if (live) setFirst(null); });
    return () => { live = false; };
  }, [props.state.settings.amuxUrl, props.state.backendRevision]);
  const enter = (mode: Mode) => {
    saveMode(mode);
    setFirst(null);
    // 目录可能含有同名项目，不复用旧库的缓存、引用和草稿。
    setRevision(n => n + 1);
  };
  if (first === undefined) return <div className="grid h-screen place-items-center bg-background"><Brand size={56} /></div>;
  if (first) return <FirstRun config={first} onDone={enter} />;
  return <Workspace key={revision} {...props} onConfigured={enter} />;
}

function Workspace({ state, route, navigate, onConfigured }: Props & { onConfigured: (mode: Mode) => void }) {
  // 设置里改了 amux 地址 / 令牌，或重新生成了服务端令牌，创作立刻断开旧连接、按新配置重连
  const target = `${amuxTarget(state.settings)}\n${state.backendRevision}`;
  const creation = useCreation(target);
  const unconfigured = creation.error === "请先在 Mac 上完成设置";
  const creating = creation.projects.filter((p) => p.run && isActiveRun(p.run.status)).length;
  const [mode, setMode] = useState<Mode>(() => bridge.demo ? "creation" : initialMode(loadMode(), route.path));
  const [settings, setSettings] = useState<SettingsGroup | null>(
    bridge.demo ? null : route.path === '/mcp' ? 'ai' : route.path === '/settings' ? 'general' : null
  );
  const [openRequest, openProject] = useState<{ name: string } | null>(null);
  const select = useCallback((m: Mode) => {
    if (m === "accounts" && blockInDemo()) return;
    setSettings(null);
    setMode(m);
    saveMode(m);
  }, []);
  // hash 只会被账号模式里的跳转或主进程（托盘「查看详情」等）改动：首次渲染之后路由一变就切回账号，免得跳转发生在隐藏的面板里
  const routeKey = `${route.path}?${route.query}`;
  const lastRoute = useRef(routeKey);
  useEffect(() => {
    if (bridge.demo || lastRoute.current === routeKey) return;
    lastRoute.current = routeKey;
    if (route.path === '/settings' || route.path === '/mcp') setSettings(route.path === '/mcp' ? 'ai' : 'general');
    else select("accounts");
  }, [routeKey, select]);
  // 主进程跳到的正好是当前 hash 时不会触发 hashchange，直接听 navigate 事件兜底
  useEffect(() => bridge.on("navigate", () => select("accounts")), [select]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        if (!blockInDemo()) setSettings('general');
        return;
      }
      const m = modeForShortcut(e);
      if (!m) return;
      e.preventDefault();
      select(m);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);
  // 创作的实时事件（复述逐字流进来）会让这里频繁重画，账号模式的元素不变就不跟着重画
  const accounts = useMemo(() => <MainWindow state={state} route={route} navigate={navigate} />, [state, route, navigate]);
  const library = useMemo(() => ({
    projects: creation.projects, config: creation.config, summaries: state.summaries,
    openProject: (name: string) => { openProject({ name }); select('creation'); },
  }), [creation.projects, creation.config, state.summaries, select]);
  const panes: Record<Mode, ReactNode> = {
    accounts: bridge.demo ? null : accounts,
    creation: (
      <OpsLibrary.Provider value={library}>
        <CreationMode creation={creation} active={!settings && mode === "creation"} openRequest={openRequest} />
      </OpsLibrary.Provider>
    ),
    ops: (
      <OpsLibrary.Provider value={library}>
        <OpsMode active={!settings && mode === "ops"} />
      </OpsLibrary.Provider>
    ),
  };
  return (
    <div className="workbench flex h-screen">
      {bridge.demo && <DemoNotice />}
      <nav className="w-[76px] flex-none bg-rail border-r pt-10 px-[8px] pb-[10px] flex flex-col gap-[4px] [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
        <div className="flex flex-col items-center gap-1 pb-5" title={`拍板 ${state.version}`}>
          <Brand />
          {bridge.demo && <span className="rounded bg-select px-1.5 py-0.5 text-caption text-muted-foreground" title="使用示例项目和账号，关闭窗口后重置">演示模式</span>}
        </div>
        <div className="relative grid auto-rows-fr [--mode-gap:4px] gap-(--mode-gap)">
          <div aria-hidden="true" className={cn(
            'pointer-events-none absolute inset-0 row-start-1 row-end-2 rounded-lg bg-primary transition-[transform,opacity] duration-[220ms] ease-out motion-reduce:transition-none',
            settings && 'opacity-0',
          )} style={{ transform: `translateY(calc(${MODES.findIndex(m => m.id === mode)} * (100% + var(--mode-gap))))` }} />
          {MODES.map((m) => {
            const badge = m.id === 'creation' ? creating : 0;
            const selected = !settings && m.id === mode;
            return (
              <button key={m.id} aria-pressed={selected} className={cn(
                'relative flex flex-col items-center gap-[3px] w-full min-h-0 pt-[8px] px-0 pb-[6px] rounded-lg font-medium transition-colors duration-[220ms] ease-out motion-reduce:transition-none',
                selected ? 'text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
              )} title={`${m.label}（⌘${m.key}）`} onClick={() => select(m.id)}>
                <Icon name={ICON[m.id]} size={20} />
                <span className="text-caption">{m.label}</span>
                {badge > 0 && <span className="absolute top-[3px] right-[10px] min-w-[15px] h-[15px] px-[4px] rounded-full bg-destructive text-destructive-foreground text-caption font-semibold leading-[15px] text-center">{badge}</span>}
              </button>
            );
          })}
        </div>
        <div className="mt-auto flex flex-col items-stretch gap-3">
          <UsageBadge />
          <button className={cn("flex flex-col items-center gap-1 rounded-lg py-2 text-caption hover:bg-select", settings && "bg-select")}
            title="设置（⌘,）" onClick={() => { if (!blockInDemo()) setSettings(settings ? null : 'general'); }}>
            <Settings size={20} />设置
          </button>
        </div>
      </nav>
      {/* 右边整块铺底色：只有模式栏透出毛玻璃，切模式时也不会露出上一帧 */}
      <div className="flex flex-1 min-w-0 flex-col bg-background">
        {unconfigured && !settings && mode !== "accounts" && (
          <div role="status" className="flex items-center justify-center gap-3 border-b bg-muted py-2 text-sm">
            请先在 Mac 上完成设置
            <Button size="xs" variant="outline" onClick={() => setSettings("library")}>设置作品库</Button>
          </div>
        )}
        {!unconfigured && creation.connection === 'offline' && (
          <div role="status" className="flex items-center justify-center gap-3 border-b bg-fill-warning py-2 text-warning">
            <WifiOff size={16} /><span title={creation.config?.httpBase}>连不上拍板服务</span>
            <Button size="xs" variant="outline" onClick={creation.retry}>重试</Button>
            {!bridge.demo && <Button size="xs" variant="ghost" onClick={() => setSettings('advanced')}>去设置</Button>}
          </div>
        )}
        <div className="relative flex-1 min-h-0">
          {MODES.map(m => {
            const hidden = !!settings || m.id !== mode;
            // 藏起来时关掉里面的过渡：按钮、开关的 transition 带着 visibility，会让上一个模式的控件多停留一两百毫秒
            return <div key={m.id} inert={hidden} className={cn('absolute inset-0', hidden && 'invisible [&_*]:transition-none')}>{panes[m.id]}</div>;
          })}
          {settings && <div className="absolute inset-0 flex"><SettingsPage group={settings} onSelect={setSettings} state={state} onConfigured={onConfigured} /></div>}
        </div>
      </div>
    </div>
  );
}

/** 模式栏最下面：拍板所有进程（主进程、各个网页）合计的 CPU 和内存，3 秒刷新；悬停看哪些网页占得多 */
function UsageBadge() {
  const [usage, setUsage] = useState<AppUsage | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void invoke<AppUsage>("app:usage").then((value) => { if (alive) setUsage(value); }).catch(() => {});
    load();
    const timer = setInterval(load, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  if (!usage) return null;
  const title = [
    `${usage.processes} 个进程 · ${usage.pages} 个网页`,
    `CPU ${Math.round(usage.cpu)}%（按一个核算，可以超过 100%）· 内存 ${formatMemory(usage.memoryMB)}`,
    "",
    ...usage.top.slice(0, 8).map((row) => `${row.label}　${formatMemory(row.memoryMB)} · CPU ${Math.round(row.cpu)}%`),
  ].join("\n");
  return (
    <div title={title} className={cn('self-center text-muted-foreground', (usage.cpu >= 100 || usage.memoryMB >= 4096) && 'text-warning')}>
      <Activity size={16} aria-label="资源占用" />
    </div>
  );
}
