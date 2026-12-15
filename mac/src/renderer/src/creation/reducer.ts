/**
 * 把服务端事件折进创作状态，照手机 App 的 CreationReducer.swift。每一轮的状态都由
 * 服务端决定，这里只是镜像。纯函数、不改传入的对象，bun 测试里可直接引入。
 */
import { isActiveRun, type CreationEvent, type CreationProject, type CreationProjectDetail, type CreationPublication, type CreationRun } from "./types";

export interface CreationState {
  projects: CreationProject[];
  runsByProject: Record<string, CreationRun[]>;
}

export const emptyState: CreationState = { projects: [], runsByProject: {} };

export function applyEvent(state: CreationState, event: CreationEvent): CreationState {
  switch (event.type) {
    case "hello": {
      let next: CreationState = { ...state, projects: sortedProjects(event.projects) };
      for (const project of event.projects) {
        if (project.run) next = upsert(next, project.name, project.run);
      }
      return next;
    }
    case "run": {
      const next = upsert(state, event.project, event.run);
      if (!next.projects.some((p) => p.name === event.project)) return next;
      const projects = next.projects.map((p) =>
        p.name === event.project ? {
          ...p, run: isActiveRun(event.run.status) ? event.run : null,
          lastMessage: event.run.systemNotice ? p.lastMessage : event.run.text,
        } : p);
      return { ...next, projects: sortedProjects(projects) };
    }
    case "ack": {
      const runs = state.runsByProject[event.project];
      const i = runs?.findIndex((r) => r.id === event.runId) ?? -1;
      const run = runs?.[i];
      if (!runs || !run || (run.status !== "starting" && run.status !== "acking")) return state;
      const updated = runs.slice();
      updated[i] = { ...run, ack: run.ack + event.delta, status: "acking" };
      return { ...state, runsByProject: { ...state.runsByProject, [event.project]: updated } };
    }
    case "publication":
      return state;
  }
}

/** 有进行中一轮的项目排前，其余最近活动的在前 */
export function sortedProjects(projects: CreationProject[]): CreationProject[] {
  return projects.slice().sort((a, b) => {
    const aBusy = a.run != null;
    const bBusy = b.run != null;
    if (aBusy !== bBusy) return aBusy ? -1 : 1;
    return a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : 0;
  });
}

/** 用 `GET …/messages` 的列表替换；它可能比 socket 已经推来的旧，所以保留更长的 ack */
export function replaceRuns(state: CreationState, name: string, fetched: CreationRun[]): CreationState {
  const cached = new Map((state.runsByProject[name] ?? []).map((r) => [r.id, r]));
  return { ...state, runsByProject: { ...state.runsByProject, [name]: fetched.map((r) => keepingStreamedAck(r, cached.get(r.id))) } };
}

/** 缓存里最后一轮还在进行、服务端却说已空闲（或在做别的一轮）的项目：结束时我们没在听，要重拉消息 */
export function projectsToReload(hello: CreationProject[], state: CreationState): string[] {
  return hello.flatMap((project) => {
    const last = state.runsByProject[project.name]?.at(-1);
    return last && isActiveRun(last.status) && project.run?.id !== last.id ? [project.name] : [];
  });
}

/** socket 报来的一单：详情里按 id 替换，新的插到最前 */
export function upsertPublication(detail: CreationProjectDetail, publication: CreationPublication): CreationProjectDetail {
  const exists = detail.publications.some((p) => p.id === publication.id);
  const publications = exists
    ? detail.publications.map((p) => (p.id === publication.id ? publication : p))
    : [publication, ...detail.publications];
  return { ...detail, publications };
}

/** 一轮之内复述只会变长，长的就是新的 */
function keepingStreamedAck(run: CreationRun, cached: CreationRun | undefined): CreationRun {
  return cached && cached.ack.length > run.ack.length ? { ...run, ack: cached.ack } : run;
}

function upsert(state: CreationState, name: string, run: CreationRun): CreationState {
  const runs = state.runsByProject[name] ?? [];
  const i = runs.findIndex((r) => r.id === run.id);
  const updated = i >= 0 ? runs.map((r, j) => (j === i ? keepingStreamedAck(run, r) : r)) : [...runs, run];
  return { ...state, runsByProject: { ...state.runsByProject, [name]: updated } };
}
