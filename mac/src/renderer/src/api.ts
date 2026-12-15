import { useEffect, useState } from "react";
import type { AppState } from "@shared/types";

interface Bridge {
  demo: boolean;
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  on(event: string, callback: (payload: any) => void): () => void;
  /** 拖进来 / 选中的文件在本机的路径（Electron webUtils） */
  pathForFile(file: File): string;
  /** 本机家目录 */
  home: string;
}

export const bridge = (window as unknown as { shizhen: Bridge }).shizhen;
export const invoke = <T = unknown>(channel: string, ...args: unknown[]) => bridge.invoke<T>(channel, ...args);

/** 主进程推来的整体状态 */
export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null);
  useEffect(() => {
    void invoke<AppState>("state:get").then(setState);
    return bridge.on("state", setState);
  }, []);
  return state;
}

/** 主进程推来的某个事件的最新值（登录窗、平台页窗） */
export function usePushed<T>(event: string, initial: () => Promise<T | null>): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    void initial().then((v) => v && setValue(v));
    return bridge.on(event, setValue);
  }, [event]);
  return value;
}

export interface Route {
  path: string;
  query: URLSearchParams;
}

function parse(): Route {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path, search] = raw.split("?");
  return { path: path || "/", query: new URLSearchParams(search ?? "") };
}

export function useRoute(): [Route, (to: string) => void] {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const onChange = () => setRoute(parse());
    window.addEventListener("hashchange", onChange);
    const off = bridge.on("navigate", (to: string) => {
      window.location.hash = to;
    });
    return () => {
      window.removeEventListener("hashchange", onChange);
      off();
    };
  }, []);
  return [route, (to: string) => { window.location.hash = to; }];
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
