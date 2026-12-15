import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { planSummaries } from "./client";
import { reviewIndex } from "./review";
import type { AmuxConfig } from "../creation/client";
import type { CreationProject } from "../creation/types";

/** 和运营面板分时读取同一个计划列表。只在创作可见时轮询，既不拉指标也不逐项目拉详情。 */
export function useReview(active: boolean, projects: CreationProject[], config: AmuxConfig | null) {
  const [index, setIndex] = useState<ReturnType<typeof reviewIndex>>();
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    setIndex(undefined);
    setError(null);
  }, [config?.httpBase, config?.token]);
  const reload = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const next = await planSummaries();
      if (id !== sequence.current) return;
      const result = reviewIndex(next);
      setIndex(result);
      setError(null);
      return result;
    } catch (e) {
      if (id === sequence.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  // 避免对话逐字推送时反复查询，项目新增、出新版、开始或结束制作时才提前刷新。
  const revision = useMemo(() => projects.map(p =>
    JSON.stringify([p.name, p.latest?.version, p.run?.id, p.run?.status])).sort().join("\n"), [projects]);
  useEffect(() => {
    if (!active) return;
    void reload();
    const timer = window.setInterval(reload, 30_000);
    window.addEventListener("focus", reload);
    return () => {
      ++sequence.current;
      clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [active, revision, reload, config?.httpBase, config?.token]);
  const empty = useMemo(() => reviewIndex([]), []);
  return { ...(index ?? empty), loaded: !!index, error, reload };
}
