/**
 * 创作模式的状态：项目列表、每个打开过的项目的对话和详情，由 `/api/creation/ws` 保持实时，
 * 照手机 App 的 CreationStore.swift。视图只管画，状态由服务端决定。
 * `connection` 为 offline 时视图显示「连不上 amux（地址）」+「重试」，重试即 `retry()`。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { connectSocket, shownStatus, type SocketStatus } from "../amuxSocket";
import * as client from "./client";
import type { AmuxConfig, PublicationAction } from "./client";
import { applyEvent, emptyState, projectsToReload, replaceRuns, upsertPublication, type CreationState } from "./reducer";
import { isActiveRun, parseEvent, type CreationEvent, type CreationProject, type CreationProjectDetail, type CreationPublication, type CreationQuote, type CreationRun, type CreationSpec, type PublishAccount } from "./types";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `target` 是 amuxTarget(设置)：地址或令牌一改就断开旧连接、按新地址重连并重拉列表 */
export function useCreation(target: string) {
  const [state, setState] = useState<CreationState>(emptyState);
  const [details, setDetails] = useState<Record<string, CreationProjectDetail>>({});
  const [connection, setConnection] = useState<SocketStatus>("connecting");
  const [config, setConfig] = useState<AmuxConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 事件回调里要拿最新的 state（算哪些项目要重拉），所以另存一份在 ref 里
  const stateRef = useRef(emptyState);
  const stopRef = useRef<(() => void) | null>(null);

  const actions = useMemo(() => {
    const commit = (f: (s: CreationState) => CreationState) => {
      stateRef.current = f(stateRef.current);
      setState(stateRef.current);
    };
    const updateDetail = (name: string, f: (d: CreationProjectDetail) => CreationProjectDetail) =>
      setDetails((all) => (all[name] ? { ...all, [name]: f(all[name]) } : all));
    const keep = (name: string, publication: CreationPublication) => {
      updateDetail(name, (d) => upsertPublication(d, publication));
      return publication;
    };

    const loadMessages = async (name: string) => {
      const runs = await client.messages(name);
      commit((s) => replaceRuns(s, name, runs));
    };
    const loadDetail = async (name: string) => {
      const detail = await client.project(name);
      setDetails((all) => ({ ...all, [name]: detail }));
    };
    /** 离线期间结束的一轮收不到最后的事件，重拉这些项目的消息 */
    const reloadEnded = (projects: CreationProject[]) => {
      for (const name of projectsToReload(projects, stateRef.current)) void loadMessages(name).catch(() => {});
    };

    const refresh = async () => {
      try {
        const projects = await client.projects();
        setError(null);
        reloadEnded(projects);
        commit((s) => applyEvent(s, { type: "hello", projects }));
      } catch (e) {
        setError(message(e));
      }
    };

    const onEvent = (event: CreationEvent) => {
      if (event.type === "hello") {
        setError(null);
        reloadEnded(event.projects);
      }
      commit((s) => applyEvent(s, event));
      if (event.type === "publication") keep(event.project, event.publication);
      // 结束的一轮可能出了新版本：列表上的摘要（最新版本、时长、封面）以服务端为准
      if (event.type === "run" && !isActiveRun(event.run.status) && event.run.status !== "superseded") {
        void refresh();
      }
    };

    const connect = () =>
      connectSocket(
        async () => {
          const cfg = await client.amuxConfig();
          setConfig(cfg);
          return client.eventsUrl(cfg);
        },
        (data) => {
          let raw: unknown;
          try {
            raw = JSON.parse(data);
          } catch {
            return;
          }
          const event = parseEvent(raw);
          if (event) onEvent(event);
        },
        (status) => setConnection((prev) => shownStatus(prev, status)),
      );

    return {
      connect,
      refresh,
      loadDetail,
      /** 立刻重连并刷新列表（「重试」按钮） */
      retry() {
        stopRef.current?.();
        stopRef.current = connect();
        void refresh();
      },
      /** 打开一个项目：拉它的对话和详情 */
      async load(name: string) {
        await Promise.all([loadMessages(name), loadDetail(name)]);
      },
      send: (name: string, text: string, quotes: CreationQuote[] = []) => client.send(name, text, quotes),
      /** 新建项目，返回项目名 */
      async create(request: string, quotes: CreationQuote[], spec: CreationSpec) {
        const reply = await client.create(request, quotes, spec);
        await refresh();
        return reply.name;
      },
      stopRun: client.stopRun,
      retryRun: (name: string, runId: string) => client.retry(name, runId),
      async setProjectTags(name: string, input: string[]) {
        const tags = await client.setProjectTags(name, input);
        commit(s => ({ ...s, projects: s.projects.map(p => p.name === name ? { ...p, tags } : p) }));
        updateDetail(name, d => ({ ...d, tags }));
      },
      async setFinal(name: string, version: string) {
        await client.setFinal(name, version);
        commit((s) => ({ ...s, projects: s.projects.map((p) => (p.name === name ? { ...p, finalVersion: version } : p)) }));
        updateDetail(name, (d) => ({
          ...d, finalVersion: version, versionList: d.versionList.map((v) => ({ ...v, final: v.version === version })),
        }));
      },
      async remove(name: string) {
        await client.remove(name);
        commit((s) => {
          const { [name]: _gone, ...runsByProject } = s.runsByProject;
          return { projects: s.projects.filter((p) => p.name !== name), runsByProject };
        });
        setDetails(({ [name]: _gone, ...rest }) => rest);
      },
      styles: client.styles,
      voices: client.voices,
      upload: client.upload,
      publishAccounts: client.publishAccounts,
      /** 以下每个都返回服务端此刻的这一单，之后由 socket 保持最新 */
      startDraft: async (name: string, version: string, account: PublishAccount, request: string) =>
        keep(name, await client.startDraft(name, version, account, request)),
      publicationAction: async (name: string, id: string, action: PublicationAction, body?: Record<string, unknown>) =>
        keep(name, await client.publicationAction(name, id, action, body)),
    };
  }, []);

  useEffect(() => {
    stopRef.current = actions.connect();
    void actions.refresh();
    return () => {
      stopRef.current?.();
      stopRef.current = null;
    };
  }, [actions, target]);

  // 工作台切模式时保持引用不变，创作面板只在数据变化时重画。
  return useMemo(() => {
    const { connect: _connect, ...rest } = actions;
    return {
      connection,
      /** amux 地址和令牌（拼媒体地址用）；第一次连之前是 null */
      config,
      /** 最近一次拉列表的错误 */
      error,
      projects: state.projects,
      runs: (name: string): CreationRun[] => state.runsByProject[name] ?? [],
      detail: (name: string): CreationProjectDetail | undefined => details[name],
      ...rest,
    };
  }, [actions, connection, config, error, state, details]);
}
