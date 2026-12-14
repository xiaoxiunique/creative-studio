import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppState } from "@shared/types";
import { bridge, invoke, type Route } from "../api";
import { formatMemory, type AppUsage } from "@shared/usage";
import { MainWindow } from "../MainWindow";
import { XianyuMode } from "../XianyuMode";
import { CreationMode } from "../creation/CreationMode";
import { CronMode } from "../cron/CronMode";
import { OpsMode } from "../ops/OpsMode";
import { isActiveRun } from "../creation/types";
import { useCreation } from "../creation/useCreation";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "../icons";
import { amuxTarget } from "./amuxSettings";
import { MODES, initialMode, loadMode, modeForShortcut, saveMode, type Mode } from "./modes";

/** 主窗口外壳：最左一列模式栏（⌘1–5 切换，红绿灯在它顶上），账号模式就是原来的 MainWindow。
 *  切换时其他模式保持挂载（display:none），创作的 WebSocket 不会因此断开。
 *  创作的状态在这里持有；模式栏的徽标是创作里有一轮正在做的项目数 */
const ICON: Record<Mode, IconName> = { accounts: "person", xianyu: "fish", creation: "film", ops: "chart", cron: "clock" };

export function Workbench({ state, route, navigate }: { state: AppState; route: Route; navigate: (to: string) => void }) {
  // 设置里改了 amux 地址 / 令牌，创作立刻断开旧连接、按新地址重连
  const target = amuxTarget(state.settings);
  const creation = useCreation(target);
  const creating = creation.projects.filter((p) => p.run && isActiveRun(p.run.status)).length;
  const [mode, setMode] = useState<Mode>(() => initialMode(loadMode(), route.path));
  const select = (m: Mode) => {
    setMode(m);
    saveMode(m);
  };
  // hash 只会被账号模式里的跳转或主进程（托盘「查看详情」等）改动：首次渲染之后路由一变就切回账号，免得跳转发生在隐藏的面板里
  const routeKey = `${route.path}?${route.query}`;
  const lastRoute = useRef(routeKey);
  useEffect(() => {
    if (lastRoute.current === routeKey) return;
    lastRoute.current = routeKey;
    select("accounts");
  }, [routeKey]);
  // 主进程跳到的正好是当前 hash 时不会触发 hashchange，直接听 navigate 事件兜底
  useEffect(() => bridge.on("navigate", () => select("accounts")), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = modeForShortcut(e);
      if (!m) return;
      e.preventDefault();
      select(m);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // 创作的实时事件（复述逐字流进来）会让这里频繁重画，账号模式的元素不变就不跟着重画
  const accounts = useMemo(() => <MainWindow state={state} route={route} navigate={navigate} />, [state, route, navigate]);
  const panes: Record<Mode, ReactNode> = {
    accounts,
    xianyu: <XianyuMode state={state} />,
    creation: <CreationMode creation={creation} active={mode === "creation"} />,
    ops: <OpsMode active={mode === "ops"} />,
    cron: <CronMode active={mode === "cron"} />,
  };
  return (
    <div className="workbench flex h-screen">
      <nav className="w-[76px] flex-none bg-side pt-[40px] px-[8px] pb-[10px] flex flex-col gap-[4px] [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
        {MODES.map((m) => {
          const badge = m.id === "creation" ? creating : 0;
          return (
            <button key={m.id} className={cn("relative flex flex-col items-center gap-[3px] w-full min-h-0 pt-[8px] px-0 pb-[6px] rounded-[10px] font-medium", m.id === mode ? "bg-select text-text" : "bg-transparent text-fg-muted hover:text-text")} title={`${m.label}（⌘${m.key}）`} onClick={() => select(m.id)}>
              <Icon name={ICON[m.id]} size={20} />
              <span className="text-[11px]">{m.label}</span>
              {badge > 0 && <span className="absolute top-[3px] right-[10px] min-w-[15px] h-[15px] px-[4px] rounded-full bg-bad text-white text-[10px] font-semibold leading-[15px] text-center">{badge}</span>}
            </button>
          );
        })}
        <UsageBadge />
      </nav>
      {MODES.map((m) => (
        <div key={m.id} className="flex-1 min-w-0" style={m.id === mode ? undefined : { display: "none" }}>{panes[m.id]}</div>
      ))}
    </div>
  );
}

/** 模式栏最下面：薯薯所有进程（主进程、各个网页）合计的 CPU 和内存，3 秒刷新；悬停看哪些网页占得多 */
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
    <div className="mt-auto flex flex-col items-center gap-[1px] pt-[6px] text-[10px] leading-[13px] text-fg-muted tabular-nums" title={title}>
      <span className={cn(usage.cpu >= 100 && "text-bad")}>CPU {Math.round(usage.cpu)}%</span>
      <span className={cn(usage.memoryMB >= 4096 && "text-bad")}>{formatMemory(usage.memoryMB)}</span>
    </div>
  );
}
