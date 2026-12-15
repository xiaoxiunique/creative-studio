/** 运营模式的状态：选题列表、选中的选题和它的看板数据。进入模式时和每 30 秒拉一次，做完操作马上再拉 */
import { useCallback, useEffect, useRef, useState } from "react";
import { blockInDemo } from "../workbench/DemoNotice";
import * as client from "./client";
import { withHistory } from "./board";
import type { Topic, TopicDetail } from "./types";

const POLL_MS = 30_000;

export function useOps(active: boolean) {
  const [loaded, setLoaded] = useState(false);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TopicDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestId = useRef(0);
  const refreshing = Object.values(detail?.stats ?? {}).some(s => s.loading);
  const refresh = useCallback(async (metrics?: "open" | "refresh") => {
    const id = ++requestId.current;
    try {
      const summaries = await client.planSummaries();
      const list = summaries.map(({ plan }) => plan);
      if (id !== requestId.current) return;
      setTopics(list);
      setLoaded(true);
      const name = list.find(p => p.name === selected)?.name ?? list[0]?.name ?? null;
      if (name !== selected) setSelected(name);
      const next = name ? await client.detail(name, metrics) : null;
      if (id !== requestId.current) return;
      setDetail(next ? withHistory(next, summaries) : null);
      setError(null);
    } catch (e) {
      if (id !== requestId.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selected]);

  useEffect(() => {
    if (!active) return;
    void refresh("open");
  }, [active, refresh]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), refreshing ? 2000 : POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh, refreshing]);

  /** 做一件事，失败把原因留给界面，成功后立刻刷新 */
  const act = useCallback(
    async (f: () => Promise<unknown>) => {
      if (blockInDemo()) return;
      try {
        await f();
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      await refresh();
    },
    [refresh],
  );

  return { loaded, topics, selected, select: setSelected, detail, error, refresh, refreshing, act };
}
