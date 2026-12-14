/** 工作台的三个模式：账号（原来的主界面）/ 创作 / 运营。纯逻辑，不碰 DOM 和 React，bun 测试里可直接引入 */
export type Mode = "accounts" | "creation" | "ops";

export const MODES: { id: Mode; label: string; key: "1" | "2" | "3" }[] = [
  { id: "accounts", label: "账号", key: "1" },
  { id: "creation", label: "创作", key: "2" },
  { id: "ops", label: "运营", key: "3" },
];

const STORAGE_KEY = "workbench.mode";

/** ⌘1–3 对应的模式；只认 ⌘，Ctrl 和其他键返回 null */
export function modeForShortcut(e: { metaKey: boolean; ctrlKey: boolean; key: string }): Mode | null {
  if (!e.metaKey || e.ctrlKey) return null;
  return MODES.find((m) => m.key === e.key)?.id ?? null;
}

/** 上次停留的模式；没存过或不认识就回到账号 */
export function loadMode(): Mode {
  const saved = localStorage.getItem(STORAGE_KEY);
  return MODES.find((m) => m.id === saved)?.id ?? "accounts";
}

export function saveMode(mode: Mode): void {
  localStorage.setItem(STORAGE_KEY, mode);
}

/** 启动时的模式：窗口直接打开到某个账号页面（路由不是 "/"）就从账号开始，否则用记住的模式 */
export function initialMode(remembered: Mode, initialPath: string): Mode {
  return initialPath === "/" ? remembered : "accounts";
}
